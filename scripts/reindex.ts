import { Client } from '@elastic/elasticsearch';
import { faker } from '@faker-js/faker';

const ELASTIC_URL = process.env.ELASTIC_URL || 'http://localhost:9200';
const INDEX = process.env.ELASTIC_INDEX || 'products';

const client = new Client({ node: ELASTIC_URL });

function makeProduct(i: number) {
  const brand = faker.helpers.arrayElement([
    'Apple',
    'Samsung',
    'Xiaomi',
    'Nike',
    'Adidas',
    'Sony',
    'LG',
  ]);
  const category = faker.helpers.arrayElement([
    'smartphones',
    'laptops',
    'shoes',
    'tv',
    'headphones',
  ]);
  const title = `${brand} ${faker.commerce.productName()}`;
  const description = faker.commerce.productDescription();
  const popularity = faker.number.int({ min: 0, max: 1000 });

  return {
    id: String(i),
    title,
    description,
    brand,
    category,
    price: Number(faker.commerce.price({ min: 10, max: 2000 })),
    popularity,
    created_at: faker.date.recent({ days: 365 }).toISOString(),
    title_suggest: {
      input: [title],
      weight: Math.max(1, popularity),
      contexts: {
        brand: [brand],
        category: [category],
      },
    },
  };
}

async function recreateIndex() {
  const exists = await client.indices.exists({ index: INDEX });
  if (exists) {
    await client.indices.delete({ index: INDEX });
  }

  await client.indices.create({
    index: INDEX,
    mappings: {
      properties: {
        id: { type: 'keyword' },
        title: {
          type: 'text',
          fields: {
            keyword: { type: 'keyword' },
            autocomplete: { type: 'search_as_you_type' },
          },
        },
        description: { type: 'text' },
        brand: { type: 'keyword' },
        category: { type: 'keyword' },
        price: { type: 'double' },
        popularity: { type: 'integer' },
        created_at: { type: 'date' },
        title_suggest: {
          type: 'completion',
          contexts: [
            { name: 'brand', type: 'category' },
            { name: 'category', type: 'category' },
          ],
        },
      },
    },
  });
}

async function bulkIndex(count = 20000) {
  await recreateIndex();

  const batchSize = 1000;

  for (let start = 1; start <= count; start += batchSize) {
    const end = Math.min(start + batchSize - 1, count);
    const operations: any[] = [];

    for (let i = start; i <= end; i++) {
      operations.push({ index: { _index: INDEX, _id: String(i) } });
      operations.push(makeProduct(i));
    }

    const resp = await client.bulk({ refresh: false, operations });
    if (resp.errors) {
      console.log(`Bulk ${start}-${end} finished with errors`);
    } else {
      console.log(`Bulk ${start}-${end} indexed`);
    }
  }

  await client.indices.refresh({ index: INDEX });
  console.log(`Indexed ${count} docs into ${INDEX}`);
}

bulkIndex().catch(console.error);
