(() => {
  const form = document.getElementById('search-form');
  if (!form) return;

  const input = document.getElementById('q');
  const autocompleteWrap = input.closest('.relative');
  const suggestBox = document.getElementById('suggest-box');
  const sortSelect = document.getElementById('sort');
  const sizeSelect = document.getElementById('size');
  const brandSelect = document.getElementById('brand');
  const categorySelect = document.getElementById('category');
  const minPriceInput = document.getElementById('minPrice');
  const maxPriceInput = document.getElementById('maxPrice');
  const resetButton = document.getElementById('reset');
  const result = document.getElementById('result');
  const prevButton = document.getElementById('prev');
  const nextButton = document.getElementById('next');
  const pageInfo = document.getElementById('page-info');
  const itemsRoot = document.getElementById('items');

  const state = {
    page: 1,
    totalPages: 1,
    suggestItems: [],
    activeSuggestIndex: -1,
  };

  let suggestTimer = null;
  let suggestAbort = null;
  let suggestRequestId = 0;

  const escapeHtml = (value) =>
    String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');

  const formatPrice = (value) => {
    if (typeof value !== 'number' || Number.isNaN(value)) return '—';
    return new Intl.NumberFormat('ru-RU').format(value) + ' ₽';
  };

  const setFacetOptions = (select, options, allLabel, currentValue) => {
    select.innerHTML = '';

    const allOption = document.createElement('option');
    allOption.value = '';
    allOption.textContent = allLabel;
    select.appendChild(allOption);

    options.forEach((option) => {
      const item = document.createElement('option');
      item.value = option.value;
      item.textContent = option.value + ' (' + option.count + ')';
      select.appendChild(item);
    });

    if (currentValue) {
      select.value = currentValue;
    }
  };

  const renderSuggestLabel = (value, query) => {
    const source = String(value ?? '');
    const q = String(query ?? '').trim();
    if (!q) return escapeHtml(source);

    const lowerSource = source.toLowerCase();
    const lowerQ = q.toLowerCase();
    const matchIndex = lowerSource.indexOf(lowerQ);
    if (matchIndex === -1) return escapeHtml(source);

    const start = source.slice(0, matchIndex);
    const middle = source.slice(matchIndex, matchIndex + q.length);
    const end = source.slice(matchIndex + q.length);

    return (
      escapeHtml(start) +
      '<mark>' + escapeHtml(middle) + '</mark>' +
      escapeHtml(end)
    );
  };

  const formatSuggestMeta = (item) => {
    const parts = [];

    if (item.brand) parts.push(item.brand);
    if (item.category) parts.push(item.category);
    if (typeof item.price === 'number') parts.push(formatPrice(item.price));
    if (item.source === 'fallback') parts.push('fallback');

    return parts.length ? parts.join(' • ') : 'Без доп. данных';
  };

  const hideSuggestions = () => {
    state.activeSuggestIndex = -1;
    suggestBox.classList.add('hidden');
  };

  const showSuggestions = () => {
    suggestBox.classList.remove('hidden');
  };

  const setActiveSuggestion = (index) => {
    const items = Array.from(suggestBox.querySelectorAll('.suggest-item'));
    if (!items.length) {
      state.activeSuggestIndex = -1;
      return;
    }

    const next = (index + items.length) % items.length;
    state.activeSuggestIndex = next;

    items.forEach((item, current) => {
      item.classList.toggle('active', current === next);
    });

    items[next].scrollIntoView({ block: 'nearest' });
  };

  const setSuggestions = (items, query, { showEmpty } = { showEmpty: false }) => {
    state.suggestItems = items;
    state.activeSuggestIndex = -1;

    if (!items.length) {
      if (showEmpty) {
        suggestBox.innerHTML =
          '<div class="px-4 py-3 text-sm text-slate-500">Нет подсказок</div>';
        showSuggestions();
        return;
      }

      suggestBox.innerHTML = '';
      hideSuggestions();
      return;
    }

    suggestBox.innerHTML = items
      .map(
        (item, index) =>
          '<button type="button" class="suggest-item" data-index="' +
          index +
          '">' +
          '<div class="text-sm font-semibold text-slate-800">' +
          renderSuggestLabel(item.title, query) +
          '</div>' +
          '<div class="mt-1 text-xs text-slate-500">' +
          escapeHtml(formatSuggestMeta(item)) +
          '</div>' +
          '</button>',
      )
      .join('');

    showSuggestions();
  };

  const applySuggestion = (index, { run = true } = { run: true }) => {
    const item = state.suggestItems[index];
    if (!item || typeof item.title !== 'string') return false;

    input.value = item.title;
    hideSuggestions();

    if (run) {
      runSearch(1);
    }

    return true;
  };

  const loadSuggestions = async () => {
    const q = input.value.trim();
    if (q.length < 2) {
      setSuggestions([], q);
      return;
    }

    const requestId = ++suggestRequestId;

    if (suggestAbort) {
      suggestAbort.abort();
    }

    suggestAbort = new AbortController();

    try {
      const params = new URLSearchParams();
      params.set('q', q);
      params.set('size', '8');

      if (brandSelect.value) params.set('brand', brandSelect.value);
      if (categorySelect.value) params.set('category', categorySelect.value);
      if (minPriceInput.value) params.set('minPrice', minPriceInput.value);
      if (maxPriceInput.value) params.set('maxPrice', maxPriceInput.value);

      const response = await fetch('/suggest?' + params.toString(), {
        signal: suggestAbort.signal,
      });

      if (!response.ok) {
        if (requestId !== suggestRequestId) return;
        setSuggestions([], q);
        return;
      }

      const data = await response.json();
      if (requestId !== suggestRequestId) return;

      const items = Array.isArray(data.items)
        ? data.items.filter(
            (item) =>
              item && typeof item === 'object' && typeof item.title === 'string',
          )
        : [];

      setSuggestions(items, q, { showEmpty: true });
    } catch (error) {
      if (requestId !== suggestRequestId) return;
      if (error && error.name === 'AbortError') return;
      setSuggestions([], q);
    }
  };

  const renderFacets = (facets) => {
    const brands = Array.isArray(facets?.brands) ? facets.brands : [];
    const categories = Array.isArray(facets?.categories) ? facets.categories : [];

    setFacetOptions(brandSelect, brands, 'Все бренды', brandSelect.value);
    setFacetOptions(categorySelect, categories, 'Все категории', categorySelect.value);

    const minPrice = facets?.price?.min;
    const maxPrice = facets?.price?.max;

    minPriceInput.placeholder =
      typeof minPrice === 'number' ? 'Цена от (' + Math.floor(minPrice) + ')' : 'Цена от';
    maxPriceInput.placeholder =
      typeof maxPrice === 'number' ? 'Цена до (' + Math.ceil(maxPrice) + ')' : 'Цена до';
  };

  const renderItems = (items) => {
    if (!Array.isArray(items) || !items.length) {
      itemsRoot.innerHTML =
        '<article class="rounded-2xl border border-slate-200 bg-white/80 p-6 text-center text-sm text-slate-500">Ничего не найдено</article>';
      return;
    }

    itemsRoot.innerHTML = items
      .map((item, index) => {
        const title = escapeHtml(item.title || 'Без названия');
        const brand = escapeHtml(item.brand || '—');
        const category = escapeHtml(item.category || '—');
        const id = escapeHtml(item.id || '—');
        const score =
          typeof item.score === 'number' ? item.score.toFixed(3) : '—';
        const price = formatPrice(item.price);

        return (
          '<article class="animate-rise rounded-2xl border border-slate-200 bg-white/90 p-4 shadow-sm transition duration-200 hover:-translate-y-0.5 hover:shadow-lg" style="animation-delay:' +
          Math.min(index * 35, 260) +
          'ms">' +
          '<div class="mb-2 font-display text-lg leading-tight text-slate-900">' +
          title +
          '</div>' +
          '<div class="mb-1 text-xs uppercase tracking-wide text-ocean/90">ID: ' +
          id +
          '</div>' +
          '<div class="mb-2 text-sm text-slate-600">' +
          brand +
          ' • ' +
          category +
          '</div>' +
          '<div class="mb-2 inline-flex rounded-full bg-slate-100 px-2 py-1 text-xs font-medium text-slate-600">Score: ' +
          score +
          '</div>' +
          '<div class="text-lg font-semibold text-clay">' +
          price +
          '</div>' +
          '</article>'
        );
      })
      .join('');
  };

  const updatePager = (total, size, page) => {
    const safeSize = Number(size) > 0 ? Number(size) : 10;
    const totalPages = Math.max(1, Math.ceil(Number(total || 0) / safeSize));

    state.page = page;
    state.totalPages = totalPages;

    pageInfo.textContent = 'Страница ' + page + ' из ' + totalPages;
    prevButton.disabled = page <= 1;
    nextButton.disabled = page >= totalPages;
  };

  const buildQuery = (page) => {
    const params = new URLSearchParams();
    const q = input.value.trim();

    if (q) params.set('q', q);
    if (sortSelect.value) params.set('sort', sortSelect.value);
    if (brandSelect.value) params.set('brand', brandSelect.value);
    if (categorySelect.value) params.set('category', categorySelect.value);
    if (minPriceInput.value) params.set('minPrice', minPriceInput.value);
    if (maxPriceInput.value) params.set('maxPrice', maxPriceInput.value);

    params.set('size', sizeSelect.value || '10');
    params.set('page', String(page));

    return params.toString();
  };

  const runSearch = async (page) => {
    suggestRequestId += 1;

    if (suggestTimer) {
      clearTimeout(suggestTimer);
      suggestTimer = null;
    }

    if (suggestAbort) {
      suggestAbort.abort();
      suggestAbort = null;
    }

    hideSuggestions();
    state.suggestItems = [];
    suggestBox.innerHTML = '';

    result.textContent = 'Загрузка...';
    itemsRoot.innerHTML =
      '<div class="rounded-2xl border border-slate-200 bg-white/70 p-6 text-sm text-slate-500">Обновляем результаты...</div>';

    try {
      const response = await fetch('/search?' + buildQuery(page));
      if (!response.ok) {
        throw new Error('HTTP ' + response.status);
      }

      const data = await response.json();
      const currentPage = Number(data.page ?? page) || 1;
      const currentSize = Number(data.size ?? sizeSelect.value) || 10;
      const total = Number(data.total ?? 0) || 0;

      renderFacets(data.facets);
      renderItems(data.items);
      updatePager(total, currentSize, currentPage);

      result.textContent =
        'Найдено: ' + total +
        ' • Страница: ' + currentPage +
        ' • Размер: ' + currentSize;
    } catch (error) {
      result.textContent = 'Ошибка: ' + error;
      itemsRoot.innerHTML =
        '<article class="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">Не удалось загрузить данные. Попробуйте еще раз.</article>';
      pageInfo.textContent = 'Страница 1 из 1';
      prevButton.disabled = true;
      nextButton.disabled = true;
    }
  };

  const refreshSuggestionsIfNeeded = () => {
    if (document.activeElement === input && input.value.trim().length >= 2) {
      loadSuggestions();
    }
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();

    if (!suggestBox.classList.contains('hidden') && state.activeSuggestIndex >= 0) {
      if (applySuggestion(state.activeSuggestIndex)) {
        return;
      }
    }

    runSearch(1);
  });

  input.addEventListener('input', () => {
    if (suggestTimer) clearTimeout(suggestTimer);
    suggestTimer = setTimeout(loadSuggestions, 200);
  });

  input.addEventListener('focus', () => {
    if (state.suggestItems.length && input.value.trim().length >= 2) {
      showSuggestions();
    }
  });

  input.addEventListener('keydown', (event) => {
    if (suggestBox.classList.contains('hidden') || !state.suggestItems.length) {
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveSuggestion(state.activeSuggestIndex + 1);
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveSuggestion(state.activeSuggestIndex - 1);
      return;
    }

    if (event.key === 'Enter' && state.activeSuggestIndex >= 0) {
      event.preventDefault();
      applySuggestion(state.activeSuggestIndex);
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      hideSuggestions();
    }
  });

  suggestBox.addEventListener('mousedown', (event) => {
    const item = event.target.closest('.suggest-item');
    if (!item) return;

    event.preventDefault();
    const index = Number(item.getAttribute('data-index'));
    if (Number.isNaN(index)) return;

    applySuggestion(index);
  });

  document.addEventListener('click', (event) => {
    if (!autocompleteWrap.contains(event.target)) {
      hideSuggestions();
    }
  });

  resetButton.addEventListener('click', () => {
    input.value = '';
    sortSelect.value = '';
    sizeSelect.value = '10';
    brandSelect.value = '';
    categorySelect.value = '';
    minPriceInput.value = '';
    maxPriceInput.value = '';
    setSuggestions([], '');
    runSearch(1);
  });

  sortSelect.addEventListener('change', () => runSearch(1));
  sizeSelect.addEventListener('change', () => runSearch(1));

  brandSelect.addEventListener('change', () => {
    runSearch(1);
    refreshSuggestionsIfNeeded();
  });

  categorySelect.addEventListener('change', () => {
    runSearch(1);
    refreshSuggestionsIfNeeded();
  });

  minPriceInput.addEventListener('change', refreshSuggestionsIfNeeded);
  maxPriceInput.addEventListener('change', refreshSuggestionsIfNeeded);

  prevButton.addEventListener('click', () => {
    if (state.page > 1) {
      runSearch(state.page - 1);
    }
  });

  nextButton.addEventListener('click', () => {
    if (state.page < state.totalPages) {
      runSearch(state.page + 1);
    }
  });

  runSearch(1);
})();
