import {
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Query,
  Req,
} from '@nestjs/common';
import { estypes } from '@elastic/elasticsearch';
import type { Request } from 'express';
import { ElasticsearchService } from './elasticsearch/elasticsearch.service';

type ProductDocument = {
  id?: string | number;
  title?: string;
  description?: string;
  brand?: string;
  category?: string;
  price?: number;
  popularity?: number;
  created_at?: string;
  title_suggest?: {
    input?: string[];
    weight?: number;
    contexts?: {
      brand?: string[];
      category?: string[];
    };
  };
};

type SearchAggregations = {
  brands?: estypes.AggregationsStringTermsAggregate;
  categories?: estypes.AggregationsStringTermsAggregate;
  price?: estypes.AggregationsStatsAggregate;
};

type FacetOption = {
  value: string;
  count: number;
};

type SuggestFilters = {
  brands: string[];
  categories: string[];
  minPrice?: number;
  maxPrice?: number;
};

type SuggestItem = {
  id: string;
  title: string;
  brand: string | null;
  category: string | null;
  price: number | null;
  popularity: number | null;
  score: number | null;
  source: 'completion' | 'fallback';
};

type SuggestResponse = {
  q: string;
  size: number;
  items: SuggestItem[];
};

function normalizeBuckets(
  buckets?: estypes.AggregationsBuckets<estypes.AggregationsStringTermsBucket>,
): estypes.AggregationsStringTermsBucket[] {
  if (!buckets) return [];
  return Array.isArray(buckets) ? buckets : Object.values(buckets);
}

function bucketsToFacetOptions(
  buckets?: estypes.AggregationsBuckets<estypes.AggregationsStringTermsBucket>,
): FacetOption[] {
  return normalizeBuckets(buckets)
    .map((bucket) => ({
      value: String(bucket.key ?? ''),
      count: Number(bucket.doc_count ?? 0),
    }))
    .filter((bucket) => bucket.value.length > 0)
    .sort((a, b) => b.count - a.count);
}

function toFiniteNumber(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseCsv(value?: string): string[] {
  return (value || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function parsePriceBounds(
  minPrice?: string,
  maxPrice?: string,
): {
  min?: number;
  max?: number;
  range: Record<string, number>;
} {
  const range: Record<string, number> = {};
  const min = minPrice !== undefined ? Number(minPrice) : undefined;
  const max = maxPrice !== undefined ? Number(maxPrice) : undefined;

  if (typeof min === 'number' && Number.isFinite(min)) {
    range.gte = min;
  }
  if (typeof max === 'number' && Number.isFinite(max)) {
    range.lte = max;
  }

  return { min: range.gte, max: range.lte, range };
}

function normalizeSuggestKey(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').trim();
}

function toSuggestFilterClauses(
  filters: SuggestFilters,
): estypes.QueryDslQueryContainer[] {
  const clauses: estypes.QueryDslQueryContainer[] = [];

  if (filters.brands.length) {
    clauses.push({ terms: { brand: filters.brands } });
  }
  if (filters.categories.length) {
    clauses.push({ terms: { category: filters.categories } });
  }

  const priceRange: Record<string, number> = {};
  if (typeof filters.minPrice === 'number') priceRange.gte = filters.minPrice;
  if (typeof filters.maxPrice === 'number') priceRange.lte = filters.maxPrice;
  if (Object.keys(priceRange).length) {
    clauses.push({ range: { price: priceRange } });
  }

  return clauses;
}

@Controller()
export class SearchController {
  private readonly suggestCache = new Map<
    string,
    { expiresAt: number; value: SuggestResponse }
  >();
  private readonly suggestRate = new Map<
    string,
    { windowStartedAt: number; count: number }
  >();
  private suggestContextCache: {
    expiresAt: number;
    brands: string[];
    categories: string[];
  } | null = null;
  private readonly suggestCacheTtlMs = 30_000;
  private readonly suggestCacheMaxEntries = 800;
  private readonly suggestRateWindowMs = 10_000;
  private readonly suggestRateMaxRequests = 50;
  private readonly suggestContextTtlMs = 5 * 60_000;

  constructor(private readonly es: ElasticsearchService) {}

  @Get('search')
  async search(
    @Query('q') q?: string,
    @Query('brand') brand?: string,
    @Query('category') category?: string,
    @Query('minPrice') minPrice?: string,
    @Query('maxPrice') maxPrice?: string,
    @Query('page') pageStr?: string,
    @Query('size') sizeStr?: string,
    @Query('sort') sort?: string,
  ) {
    const page = Math.max(parseInt(pageStr || '1', 10) || 1, 1);
    const size = Math.min(Math.max(parseInt(sizeStr || '10', 10) || 10, 1), 50);
    const from = (page - 1) * size;

    const filters: estypes.QueryDslQueryContainer[] = [];

    const brandList = parseCsv(brand);
    if (brandList.length) filters.push({ terms: { brand: brandList } });

    const categoryList = parseCsv(category);
    if (categoryList.length) {
      filters.push({ terms: { category: categoryList } });
    }

    const { range } = parsePriceBounds(minPrice, maxPrice);
    if (Object.keys(range).length) {
      filters.push({ range: { price: range } });
    }

    const hasQuery = Boolean(q && q.trim().length);
    const must:
      | estypes.QueryDslQueryContainer
      | estypes.QueryDslQueryContainer[] = hasQuery
      ? [
          {
            multi_match: {
              query: q!.trim(),
              fields: ['title^3', 'description', 'brand^2'],
              type: 'best_fields',
              operator: 'and',
              fuzziness: 'AUTO',
            },
          },
        ]
      : [{ match_all: {} }];

    const esQuery: estypes.QueryDslQueryContainer = {
      bool: {
        must,
        filter: filters,
      },
    };

    const sortClause =
      sort === 'price_asc'
        ? [{ price: 'asc' }]
        : sort === 'price_desc'
          ? [{ price: 'desc' }]
          : sort === 'newest'
            ? [{ created_at: 'desc' }]
            : undefined;

    const resp = await this.es.client.search<
      ProductDocument,
      SearchAggregations
    >({
      index: this.es.index,
      from,
      size,
      query: esQuery,
      ...(sortClause ? { sort: sortClause } : {}),
      track_total_hits: true,
      aggregations: {
        brands: { terms: { field: 'brand', size: 100 } },
        categories: { terms: { field: 'category', size: 100 } },
        price: { stats: { field: 'price' } },
      },
      _source: [
        'id',
        'title',
        'brand',
        'category',
        'price',
        'popularity',
        'created_at',
      ],
      highlight: hasQuery
        ? {
            fields: { title: {}, description: {} },
            pre_tags: ['<em>'],
            post_tags: ['</em>'],
          }
        : undefined,
    });

    const hits = resp.hits?.hits ?? [];
    const aggregations = resp.aggregations;
    const total =
      typeof resp.hits?.total === 'number'
        ? resp.hits.total
        : (resp.hits?.total?.value ?? hits.length);

    return {
      page,
      size,
      total,
      items: hits.map((h) => {
        const source = h._source ?? {};

        return {
          id: source.id ?? h._id,
          score: h._score,
          ...source,
          highlight: h.highlight,
        };
      }),
      facets: {
        brands: bucketsToFacetOptions(aggregations?.brands?.buckets),
        categories: bucketsToFacetOptions(aggregations?.categories?.buckets),
        price: {
          min: toFiniteNumber(aggregations?.price?.min),
          max: toFiniteNumber(aggregations?.price?.max),
        },
      },
    };
  }

  @Get('suggest')
  async suggest(
    @Query('q') q?: string,
    @Query('brand') brand?: string,
    @Query('category') category?: string,
    @Query('minPrice') minPrice?: string,
    @Query('maxPrice') maxPrice?: string,
    @Query('size') sizeStr?: string,
    @Req() req?: Request,
  ): Promise<SuggestResponse> {
    const query = (q ?? '').trim();
    const size = Math.min(Math.max(parseInt(sizeStr || '8', 10) || 8, 1), 20);

    if (query.length < 2) {
      return { q: query, size, items: [] };
    }

    this.checkSuggestRateLimit(this.resolveClientIp(req));

    const { min, max } = parsePriceBounds(minPrice, maxPrice);
    const filters: SuggestFilters = {
      brands: parseCsv(brand),
      categories: parseCsv(category),
      minPrice: min,
      maxPrice: max,
    };

    const cacheKey = this.buildSuggestCacheKey(query, size, filters);
    const cached = this.getCachedSuggest(cacheKey);
    if (cached) return cached;

    let items = await this.fetchCompletionSuggestions(query, size, filters);
    if (!items.length) {
      items = await this.fetchFallbackSuggestions(query, size, filters);
    }

    const response: SuggestResponse = {
      q: query,
      size,
      items: items.slice(0, size),
    };

    this.setCachedSuggest(cacheKey, response);
    return response;
  }

  private async fetchCompletionSuggestions(
    query: string,
    size: number,
    filters: SuggestFilters,
  ): Promise<SuggestItem[]> {
    const allContexts = await this.getSuggestContexts();
    const contexts = {
      brand: filters.brands.length ? filters.brands : allContexts.brands,
      category: filters.categories.length
        ? filters.categories
        : allContexts.categories,
    };

    if (!contexts.brand.length || !contexts.category.length) {
      return [];
    }

    try {
      const response = await this.es.client.search<ProductDocument>({
        index: this.es.index,
        size: 0,
        track_total_hits: false,
        _source: [
          'id',
          'title',
          'brand',
          'category',
          'price',
          'popularity',
          'created_at',
        ],
        suggest: {
          title_suggest: {
            text: query,
            completion: {
              field: 'title_suggest',
              skip_duplicates: true,
              size: size * 4,
              ...(query.length >= 4
                ? {
                    fuzzy: {
                      fuzziness: 1,
                      min_length: 4,
                      prefix_length: 1,
                      transpositions: true,
                    },
                  }
                : {}),
              contexts,
            },
          },
        },
      });

      const seen = new Set<string>();
      const items: SuggestItem[] = [];
      const suggestEntries = response.suggest?.title_suggest ?? [];

      for (const entry of suggestEntries) {
        const options = Array.isArray(entry.options)
          ? entry.options
          : [entry.options];
        const completionOptions =
          options as estypes.SearchCompletionSuggestOption<ProductDocument>[];

        for (const option of completionOptions) {
          const source = option._source ?? {};
          const title = (source.title ?? option.text ?? '').trim();
          if (!title) continue;
          if (!this.matchesSuggestFilters(source, filters)) continue;

          const key = normalizeSuggestKey(title);
          if (seen.has(key)) continue;
          seen.add(key);

          items.push({
            id: String(source.id ?? option._id ?? ''),
            title,
            brand: source.brand ?? null,
            category: source.category ?? null,
            price: toFiniteNumber(source.price),
            popularity: toFiniteNumber(source.popularity),
            score: toFiniteNumber(option.score ?? option._score),
            source: 'completion',
          });

          if (items.length >= size * 4) return items;
        }
      }

      return items;
    } catch {
      return [];
    }
  }

  private async fetchFallbackSuggestions(
    query: string,
    size: number,
    filters: SuggestFilters,
  ): Promise<SuggestItem[]> {
    const response = await this.es.client.search<ProductDocument>({
      index: this.es.index,
      size: size * 4,
      track_total_hits: false,
      _source: [
        'id',
        'title',
        'brand',
        'category',
        'price',
        'popularity',
        'created_at',
      ],
      query: {
        function_score: {
          query: {
            bool: {
              must: [
                {
                  multi_match: {
                    query,
                    type: 'bool_prefix',
                    fields: [
                      'title.autocomplete',
                      'title.autocomplete._2gram',
                      'title.autocomplete._3gram',
                      'title^2',
                      'brand^1.5',
                    ],
                  },
                },
              ],
              filter: toSuggestFilterClauses(filters),
            },
          },
          functions: [
            {
              field_value_factor: {
                field: 'popularity',
                factor: 0.03,
                modifier: 'sqrt',
                missing: 1,
              },
            },
            {
              gauss: {
                created_at: {
                  origin: 'now',
                  scale: '120d',
                  decay: 0.5,
                },
              },
              weight: 1.2,
            },
          ],
          score_mode: 'sum',
          boost_mode: 'sum',
        },
      },
    });

    const seen = new Set<string>();
    const items: SuggestItem[] = [];

    for (const hit of response.hits?.hits ?? []) {
      const source = hit._source ?? {};
      const title = source.title?.trim();
      if (!title) continue;
      if (!this.matchesSuggestFilters(source, filters)) continue;

      const key = normalizeSuggestKey(title);
      if (seen.has(key)) continue;
      seen.add(key);

      items.push({
        id: String(source.id ?? hit._id ?? ''),
        title,
        brand: source.brand ?? null,
        category: source.category ?? null,
        price: toFiniteNumber(source.price),
        popularity: toFiniteNumber(source.popularity),
        score: toFiniteNumber(hit._score),
        source: 'fallback',
      });

      if (items.length >= size * 4) break;
    }

    return items;
  }

  private async getSuggestContexts(): Promise<{
    brands: string[];
    categories: string[];
  }> {
    const now = Date.now();

    if (this.suggestContextCache && this.suggestContextCache.expiresAt > now) {
      return {
        brands: this.suggestContextCache.brands,
        categories: this.suggestContextCache.categories,
      };
    }

    const response = await this.es.client.search<unknown, SearchAggregations>({
      index: this.es.index,
      size: 0,
      track_total_hits: false,
      aggregations: {
        brands: { terms: { field: 'brand', size: 200 } },
        categories: { terms: { field: 'category', size: 200 } },
      },
    });

    const brands = bucketsToFacetOptions(
      response.aggregations?.brands?.buckets,
    ).map((item) => item.value);
    const categories = bucketsToFacetOptions(
      response.aggregations?.categories?.buckets,
    ).map((item) => item.value);

    this.suggestContextCache = {
      expiresAt: now + this.suggestContextTtlMs,
      brands,
      categories,
    };

    return { brands, categories };
  }

  private matchesSuggestFilters(
    source: ProductDocument,
    filters: SuggestFilters,
  ): boolean {
    if (filters.brands.length) {
      const brandValue = source.brand?.toLowerCase();
      const allowed = filters.brands.map((entry) => entry.toLowerCase());
      if (!brandValue || !allowed.includes(brandValue)) return false;
    }

    if (filters.categories.length) {
      const categoryValue = source.category?.toLowerCase();
      const allowed = filters.categories.map((entry) => entry.toLowerCase());
      if (!categoryValue || !allowed.includes(categoryValue)) return false;
    }

    if (
      typeof filters.minPrice === 'number' ||
      typeof filters.maxPrice === 'number'
    ) {
      const price = source.price;
      if (typeof price !== 'number' || !Number.isFinite(price)) return false;
      if (typeof filters.minPrice === 'number' && price < filters.minPrice) {
        return false;
      }
      if (typeof filters.maxPrice === 'number' && price > filters.maxPrice) {
        return false;
      }
    }

    return true;
  }

  private resolveClientIp(req?: Request): string {
    const forwarded = req?.headers['x-forwarded-for'];

    if (typeof forwarded === 'string' && forwarded.length > 0) {
      return forwarded.split(',')[0].trim();
    }
    if (Array.isArray(forwarded) && forwarded.length > 0) {
      return forwarded[0].split(',')[0].trim();
    }

    return req?.ip ?? 'unknown';
  }

  private checkSuggestRateLimit(ip: string): void {
    const now = Date.now();
    const current = this.suggestRate.get(ip);

    if (!current || now - current.windowStartedAt >= this.suggestRateWindowMs) {
      this.suggestRate.set(ip, { windowStartedAt: now, count: 1 });
      this.pruneSuggestRate(now);
      return;
    }

    current.count += 1;
    if (current.count > this.suggestRateMaxRequests) {
      throw new HttpException(
        'Too many /suggest requests',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private pruneSuggestRate(now: number): void {
    if (this.suggestRate.size < 2000) return;

    for (const [ip, state] of this.suggestRate.entries()) {
      if (now - state.windowStartedAt > this.suggestRateWindowMs * 2) {
        this.suggestRate.delete(ip);
      }
    }
  }

  private buildSuggestCacheKey(
    query: string,
    size: number,
    filters: SuggestFilters,
  ): string {
    return [
      normalizeSuggestKey(query),
      String(size),
      [...filters.brands]
        .map((entry) => entry.toLowerCase())
        .sort()
        .join(','),
      [...filters.categories]
        .map((entry) => entry.toLowerCase())
        .sort()
        .join(','),
      filters.minPrice !== undefined ? String(filters.minPrice) : '',
      filters.maxPrice !== undefined ? String(filters.maxPrice) : '',
    ].join('|');
  }

  private getCachedSuggest(key: string): SuggestResponse | null {
    const item = this.suggestCache.get(key);
    if (!item) return null;

    if (item.expiresAt <= Date.now()) {
      this.suggestCache.delete(key);
      return null;
    }

    return item.value;
  }

  private setCachedSuggest(key: string, value: SuggestResponse): void {
    this.pruneSuggestCache();
    this.suggestCache.set(key, {
      expiresAt: Date.now() + this.suggestCacheTtlMs,
      value,
    });
  }

  private pruneSuggestCache(): void {
    const now = Date.now();

    for (const [key, value] of this.suggestCache.entries()) {
      if (value.expiresAt <= now) {
        this.suggestCache.delete(key);
      }
    }

    while (this.suggestCache.size >= this.suggestCacheMaxEntries) {
      const firstKey = this.suggestCache.keys().next().value as
        | string
        | undefined;
      if (!firstKey) break;
      this.suggestCache.delete(firstKey);
    }
  }
}
