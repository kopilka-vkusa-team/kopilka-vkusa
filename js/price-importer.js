import { areCompatibleUnits, quantityToBase } from "./units.js";

export const PRICE_FEEDS_KEY = "kopilka-vkusa.price-feeds.v1";
export const MAX_PRICE_FEED_BYTES = 1024 * 1024;

export function assertPriceFeedFileSize(size) {
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new Error("Не удалось определить размер файла импорта.");
  }
  if (size > MAX_PRICE_FEED_BYTES) {
    throw new Error("Размер файла импорта не должен превышать 1 МБ.");
  }
}

function assertRecord(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label}: ожидался объект.`);
  }
}

function assertNonEmptyString(value, label) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label}: значение должно быть непустой строкой.`);
  }
}

function assertPositive(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${label}: значение должно быть конечным числом больше нуля.`);
  }
}

function assertTimestamp(value) {
  assertNonEmptyString(value, "capturedAt");
  const match = value.match(
    /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/
  );
  if (!match || !Number.isFinite(Date.parse(value))) {
    throw new Error("capturedAt должен содержать дату и время ISO 8601 с часовым поясом.");
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const calendarDate = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarDate.getUTCFullYear() !== year ||
    calendarDate.getUTCMonth() !== month - 1 ||
    calendarDate.getUTCDate() !== day
  ) {
    throw new Error("capturedAt содержит некорректную календарную дату.");
  }
}

export function validatePriceFeed(feed, catalog) {
  assertRecord(feed, "Файл импорта цен");
  if (feed.schemaVersion !== 1) {
    throw new Error("Версия файла импорта цен не поддерживается.");
  }
  if (!catalog.stores.some((store) => store.id === feed.storeId)) {
    throw new Error(`В каталоге отсутствует магазин "${feed.storeId}".`);
  }
  if (feed.currency !== catalog.currency) {
    throw new Error(`В файле импорта должна использоваться валюта ${catalog.currency}.`);
  }
  assertNonEmptyString(feed.sourceName, "sourceName");
  assertNonEmptyString(feed.region, "region");
  assertTimestamp(feed.capturedAt);
  if (!Array.isArray(feed.offers) || feed.offers.length === 0) {
    throw new Error("Файл импорта должен содержать хотя бы одно предложение.");
  }

  const productsById = new Map(catalog.products.map((product) => [product.id, product]));
  const seenOffers = new Set();
  const offers = feed.offers.map((offer, index) => {
    assertRecord(offer, `Предложение ${index + 1}`);
    const product = productsById.get(offer.productId);
    if (!product) {
      throw new Error(`В каталоге отсутствует продукт "${offer.productId}".`);
    }
    assertPositive(offer.packageQuantity, `Размер упаковки "${product.name}"`);
    if (!areCompatibleUnits(offer.packageUnit, product.baseUnit)) {
      throw new Error(`Единица упаковки "${product.name}" несовместима с каталогом.`);
    }
    const normalizedPackageQuantity = quantityToBase(
      offer.packageQuantity,
      offer.packageUnit,
      product.baseUnit
    );
    assertPositive(offer.price, `Цена "${product.name}"`);
    const offerKey = `${offer.productId}:${normalizedPackageQuantity}`;
    if (seenOffers.has(offerKey)) {
      throw new Error(`В импорте повторяется упаковка продукта "${product.name}".`);
    }
    seenOffers.add(offerKey);
    return {
      productId: offer.productId,
      packageQuantity: offer.packageQuantity,
      packageUnit: offer.packageUnit,
      price: offer.price,
    };
  });

  return {
    schemaVersion: 1,
    storeId: feed.storeId,
    currency: feed.currency,
    sourceName: feed.sourceName.trim(),
    region: feed.region.trim(),
    capturedAt: new Date(feed.capturedAt).toISOString(),
    offers,
  };
}

export function parsePriceFeed(text, catalog) {
  let feed;
  try {
    feed = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Файл импорта не является корректным JSON (${detail}).`);
  }
  return validatePriceFeed(feed, catalog);
}

export function loadImportedPriceFeeds(catalog) {
  let serializedFeeds;
  try {
    serializedFeeds = localStorage.getItem(PRICE_FEEDS_KEY);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Не удалось прочитать импортированные цены из LocalStorage (${detail}).`);
  }
  if (serializedFeeds === null) {
    return [];
  }

  let feeds;
  try {
    feeds = JSON.parse(serializedFeeds);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Не удалось прочитать сохранённые импорты цен (${detail}).`);
  }
  if (!Array.isArray(feeds)) {
    throw new Error("Сохранённые импорты цен должны быть массивом.");
  }

  const validatedFeeds = feeds.map((feed) => validatePriceFeed(feed, catalog));
  const storeIds = validatedFeeds.map((feed) => feed.storeId);
  if (new Set(storeIds).size !== storeIds.length) {
    throw new Error("Для одного магазина найдено несколько сохранённых файлов импорта.");
  }
  return validatedFeeds;
}

export function saveImportedPriceFeed(feed, catalog) {
  const validatedFeed = validatePriceFeed(feed, catalog);
  const existingFeeds = loadImportedPriceFeeds(catalog);
  const updatedFeeds = [
    ...existingFeeds.filter((item) => item.storeId !== validatedFeed.storeId),
    validatedFeed,
  ];
  try {
    localStorage.setItem(PRICE_FEEDS_KEY, JSON.stringify(updatedFeeds));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Не удалось сохранить прайс: LocalStorage недоступно или переполнено (${detail}).`);
  }
  return updatedFeeds;
}

export function applyImportedPriceFeeds(catalog, feeds) {
  const validatedFeeds = feeds.map((feed) => validatePriceFeed(feed, catalog));
  const products = catalog.products.map((product) => ({
    ...product,
    offers: product.offers.map((offer) => ({ ...offer })),
  }));
  const productsById = new Map(products.map((product) => [product.id, product]));

  for (const feed of validatedFeeds) {
    for (const importedOffer of feed.offers) {
      const product = productsById.get(importedOffer.productId);
      product.offers = product.offers.filter((offer) => offer.storeId !== feed.storeId);
    }
    for (const importedOffer of feed.offers) {
      const product = productsById.get(importedOffer.productId);
      product.offers.push({
        storeId: feed.storeId,
        packageQuantity: importedOffer.packageQuantity,
        packageUnit: importedOffer.packageUnit,
        price: importedOffer.price,
        source: {
          kind: "import",
          name: feed.sourceName,
          region: feed.region,
          observedAt: feed.capturedAt,
        },
      });
    }
  }

  return { ...catalog, products };
}
