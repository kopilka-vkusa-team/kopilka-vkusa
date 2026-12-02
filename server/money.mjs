const MAX_PACKAGE_PRICE_KOPECKS = 100000000n;
const MAX_SCENARIO_CHECKOUT_KOPECKS = 100000000000n;
const MAX_PACKAGE_COUNT = 10000n;

export function moneyToKopecks(value) {
  if (typeof value !== "string" || !/^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.test(value)) {
    throw new TypeError("Money must be a canonical decimal string");
  }
  const [rubles, fraction = ""] = value.split(".");
  const kopecks = BigInt(rubles) * 100n + BigInt(fraction.padEnd(2, "0") || "0");
  if (kopecks < 0n) {
    throw new RangeError("Money cannot be negative");
  }
  return kopecks;
}

export function kopecksToMoney(value) {
  if (typeof value !== "bigint" || value < 0n) {
    throw new TypeError("Kopecks must be a nonnegative BigInt");
  }
  return `${value / 100n}.${String(value % 100n).padStart(2, "0")}`;
}

function quantityToMilli(value, label) {
  if (typeof value !== "string" || !/^(0|[1-9]\d*)(?:\.(\d{1,3}))?$/.test(value)) {
    throw new TypeError(`${label} must be a decimal string with at most 3 places`);
  }
  const [whole, fraction = ""] = value.split(".");
  const milli = BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, "0") || "0");
  if (milli <= 0n) {
    throw new RangeError(`${label} must be positive`);
  }
  return milli;
}

function ceilDivide(numerator, denominator) {
  return (numerator + denominator - 1n) / denominator;
}

function roundHalfUp(numerator, denominator) {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

function evaluateOffer(candidate, purchaseMilli) {
  const price = moneyToKopecks(candidate.packagePrice);
  if (price <= 0n || price > MAX_PACKAGE_PRICE_KOPECKS) {
    throw new RangeError("Package price is outside the configured limit");
  }
  const packageMilli = quantityToMilli(candidate.packageBaseQuantity, "Package base quantity");
  const packageCount = ceilDivide(purchaseMilli, packageMilli);
  if (packageCount > MAX_PACKAGE_COUNT) {
    throw new RangeError("Package count exceeds the configured limit");
  }
  const checkout = packageCount * price;
  if (checkout > MAX_SCENARIO_CHECKOUT_KOPECKS) {
    throw new RangeError("Scenario checkout exceeds the configured limit");
  }
  const purchasedMilli = packageCount * packageMilli;
  const used = roundHalfUp(checkout * purchaseMilli, purchasedMilli);
  return {
    storeId: candidate.storeId,
    storeOfferId: candidate.storeOfferId,
    packageCount,
    checkoutKopecks: checkout,
    usedKopecks: used,
    leftoverKopecks: checkout - used,
  };
}

export function chooseMixedOffer({ purchaseQuantity, candidates }) {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new RangeError("At least one priced offer is required");
  }
  const purchaseMilli = quantityToMilli(purchaseQuantity, "Purchase quantity");
  const ranked = candidates
    .map((candidate) => {
      if (
        typeof candidate.storeId !== "string" ||
        typeof candidate.storeOfferId !== "string" ||
        !candidate.storeId ||
        !candidate.storeOfferId
      ) {
        throw new TypeError("Each offer needs stable storeId and storeOfferId strings");
      }
      return evaluateOffer(candidate, purchaseMilli);
    })
    .sort((left, right) => {
      if (left.checkoutKopecks !== right.checkoutKopecks) {
        return left.checkoutKopecks < right.checkoutKopecks ? -1 : 1;
      }
      if (left.leftoverKopecks !== right.leftoverKopecks) {
        return left.leftoverKopecks < right.leftoverKopecks ? -1 : 1;
      }
      return left.storeId.localeCompare(right.storeId) ||
        left.storeOfferId.localeCompare(right.storeOfferId);
    });
  const selected = ranked[0];
  return {
    storeId: selected.storeId,
    storeOfferId: selected.storeOfferId,
    packageCount: selected.packageCount,
    checkout: kopecksToMoney(selected.checkoutKopecks),
    usedCost: kopecksToMoney(selected.usedKopecks),
    leftoverCost: kopecksToMoney(selected.leftoverKopecks),
  };
}
