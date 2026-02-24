# ES Catalog Search API

- Поиск товаров по тексту (`title`, `description`, `brand`) через `GET /search`.
- Поддержка фильтров: `brand`, `category`, `minPrice`, `maxPrice`.
- Поддержка сортировки, пагинации и фасетов (доступные бренды/категории/диапазон цен).
- Автокомплит через `GET /suggest`:
  - completion suggester (`title_suggest`),
  - fallback на полнотекстовый поиск,
  - учёт активных фильтров,
  - дедупликация, кэш и rate-limit.
- Простая HTML-страница с поиском и фильтрами на `GET /`.

## Быстрый запуск

1. Поднять Elasticsearch (и опционально Kibana):

```bash
docker compose up -d elasticsearch
```

2. Установить зависимости:

```bash
npm install
```

3. Проверить `.env` (пример):

```env
ELASTIC_URL=http://localhost:9200
ELASTIC_INDEX=products
```

4. Пересоздать индекс и загрузить тестовые данные:

```bash
npm run reindex
```

5. Запустить приложение:

```bash
npm run start:dev
```

6. Открыть в браузере:

- UI: `http://localhost:3000`
- Kibana (если запущена): `http://localhost:5601`

## Основные эндпоинты

### `GET /search`

Параметры: `q`, `brand`, `category`, `minPrice`, `maxPrice`, `sort`, `page`, `size`.

### `GET /suggest`

Параметры: `q`, `size`, `brand`, `category`, `minPrice`, `maxPrice`.

Возвращает список подсказок с метаданными (`id`, `title`, `brand`, `category`, `price`, `score`, `source`).

## Скриншоты нового интерфейса

### Главная (поиск + фильтры)

![Главная страница](docs/screenshots/screen-home.png)

### Автокомплит (suggest)

![Автокомплит](docs/screenshots/screen-suggest.png)

### Результаты поиска

![Результаты поиска](docs/screenshots/screen-results.png)
