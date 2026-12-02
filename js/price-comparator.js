import { quantityToBase, roundQuantity } from "./units.js";

const REQUIRED_STORE_IDS = ["pyaterochka", "magnit"];

function assertPositive(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} должно быть конечным числом больше нуля.`);
  }
}

function roundMoney(value) {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error("Сумма покупки должна быть конечной и неотрицательной.");
  }
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function priceOffer(purchaseQuantity, product, offer) {
  assertPositive(purchaseQuantity, `Количество к покупке "${product.name}"`);
  assertPositive(offer.packageQuantity, `Размер упаковки "${product.name}"`);
  assertPositive(offer.price, `Цена "${product.name}"`);
  const packageQuantity = quantityToBase(
    offer.packageQuantity,
    offer.packageUnit,
    product.baseUnit
  );
  const ratio = purchaseQuantity / packageQuantity;
  const packageCount = Math.ceil(ratio);
  const purchasedQuantity = roundQuantity(packageCount * packageQuantity);
  const leftoverQuantity = roundQuantity(Math.max(0, purchasedQuantity - purchaseQuantity));
  const unitPrice = offer.price / packageQuantity;
  const checkout = roundMoney(packageCount * offer.price);
  const usedCost = Math.min(checkout, roundMoney(purchaseQuantity * unitPrice));
  return {
    offer,
    packageCount,
    packageQuantity,
    purchasedQuantity,
    leftoverQuantity,
    unitPrice,
    checkout,
    usedCost,
    leftoverCost: roundMoney(checkout - usedCost),
  };
}

function compareOptions(left, right) {
  return (
    left.checkout - right.checkout ||
    left.leftoverCost - right.leftoverCost ||
    left.packageQuantity - right.packageQuantity ||
    left.offer.price - right.offer.price ||
    REQUIRED_STORE_IDS.indexOf(left.offer.storeId) -
      REQUIRED_STORE_IDS.indexOf(right.offer.storeId)
  );
}

function buildScenario(shoppingList, products, stores, storeId = null) {
  const productsById = new Map(products.map((product) => [product.id, product]));
  const items = shoppingList.map((item) => {
    const product = productsById.get(item.productId);
    if (!product) {
      throw new Error(`В каталоге отсутствует продукт "${item.productId}".`);
    }

    if (item.purchaseQuantity === 0) {
      return {
        ...item,
        storeId: null,
        storeName: "Запас дома",
        offer: null,
        packageCount: 0,
        packageQuantity: 0,
        purchasedQuantity: 0,
        leftoverQuantity: 0,
        checkout: 0,
        usedCost: 0,
        leftoverCost: 0,
      };
    }

    const applicableOffers = product.offers.filter(
      (offer) => storeId === null || offer.storeId === storeId
    );
    if (applicableOffers.length === 0) {
      throw new Error(
        `Для продукта "${product.name}" отсутствует цена в магазине ${storeId || "для смешанной корзины"}.`
      );
    }
    const options = applicableOffers
      .map((offer) => priceOffer(item.purchaseQuantity, product, offer))
      .sort(compareOptions);
    const selected = options[0];
    const store = stores.find((candidate) => candidate.id === selected.offer.storeId);
    if (!store) {
      throw new Error(`Неизвестный магазин "${selected.offer.storeId}" у "${product.name}".`);
    }

    return {
      ...item,
      storeId: store.id,
      storeName: store.name,
      offer: selected.offer,
      packageCount: selected.packageCount,
      packageQuantity: selected.packageQuantity,
      purchasedQuantity: selected.purchasedQuantity,
      leftoverQuantity: selected.leftoverQuantity,
      checkout: selected.checkout,
      usedCost: selected.usedCost,
      leftoverCost: selected.leftoverCost,
    };
  });

  const totals = items.reduce(
    (result, item) => {
      result.checkout += item.checkout;
      result.usedCost += item.usedCost;
      result.leftoverCost += item.leftoverCost;
      return result;
    },
    { checkout: 0, usedCost: 0, leftoverCost: 0 }
  );
  return {
    id: storeId || "mixed",
    name:
      storeId === null
        ? "Смешанная корзина"
        : stores.find((store) => store.id === storeId).name,
    items,
    checkout: roundMoney(totals.checkout),
    usedCost: roundMoney(totals.usedCost),
    leftoverCost: roundMoney(totals.leftoverCost),
  };
}

export function comparePrices({ shoppingList, products, stores }) {
  if (!Array.isArray(shoppingList) || !Array.isArray(products) || !Array.isArray(stores)) {
    throw new Error("Для сравнения цен нужны список покупок, каталог продуктов и магазины.");
  }
  for (const storeId of REQUIRED_STORE_IDS) {
    if (!stores.some((store) => store.id === storeId)) {
      throw new Error(`В каталоге отсутствует обязательный магазин "${storeId}".`);
    }
  }

  const scenarios = [
    buildScenario(shoppingList, products, stores, "pyaterochka"),
    buildScenario(shoppingList, products, stores, "magnit"),
    buildScenario(shoppingList, products, stores),
  ];
  const highestCheckout = Math.max(...scenarios.map((scenario) => scenario.checkout));
  const lowestCheckout = Math.min(...scenarios.map((scenario) => scenario.checkout));
  for (const scenario of scenarios) {
    scenario.savingsVsMostExpensive = roundMoney(highestCheckout - scenario.checkout);
    scenario.extraCostVsBest = roundMoney(scenario.checkout - lowestCheckout);
  }
  return scenarios;
}
