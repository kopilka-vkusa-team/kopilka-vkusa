const UNIT_DEFINITIONS = {
  g: { dimension: "mass", baseUnit: "g", factor: 1, label: "г" },
  kg: { dimension: "mass", baseUnit: "g", factor: 1000, label: "кг" },
  ml: { dimension: "volume", baseUnit: "ml", factor: 1, label: "мл" },
  l: { dimension: "volume", baseUnit: "ml", factor: 1000, label: "л" },
  pcs: { dimension: "count", baseUnit: "pcs", factor: 1, label: "шт." },
};

export function isSupportedUnit(unit) {
  return Object.prototype.hasOwnProperty.call(UNIT_DEFINITIONS, unit);
}

export function areCompatibleUnits(unit, baseUnit) {
  return isSupportedUnit(unit) && UNIT_DEFINITIONS[unit].baseUnit === baseUnit;
}

export function quantityToBase(quantity, unit, baseUnit, { allowZero = false } = {}) {
  if (typeof quantity !== "number" || !Number.isFinite(quantity) || quantity < 0) {
    throw new Error("Количество должно быть конечным неотрицательным числом.");
  }
  if (quantity === 0 && !allowZero) {
    throw new Error("Количество должно быть больше нуля.");
  }
  if (!areCompatibleUnits(unit, baseUnit)) {
    throw new Error(`Единицу "${unit}" нельзя преобразовать в "${baseUnit}".`);
  }

  const normalized = quantity * UNIT_DEFINITIONS[unit].factor;
  if (!Number.isFinite(normalized)) {
    throw new Error("После преобразования количество выходит за допустимые пределы.");
  }
  const rounded = roundQuantity(normalized);
  if (quantity > 0 && rounded === 0) {
    throw new Error("Количество слишком мало для точного пересчёта в базовую единицу.");
  }
  return rounded;
}

export function roundQuantity(quantity) {
  return Math.round((quantity + Number.EPSILON) * 1000) / 1000;
}

export function formatQuantity(quantity, baseUnit) {
  if (typeof quantity !== "number" || !Number.isFinite(quantity) || quantity < 0) {
    throw new Error("Нельзя отобразить некорректное количество.");
  }

  let displayQuantity = quantity;
  let displayUnit = baseUnit;
  if (baseUnit === "g" && quantity >= 1000) {
    displayQuantity = quantity / 1000;
    displayUnit = "kg";
  } else if (baseUnit === "ml" && quantity >= 1000) {
    displayQuantity = quantity / 1000;
    displayUnit = "l";
  }

  const formatted = new Intl.NumberFormat("ru-RU", {
    maximumFractionDigits: 3,
  }).format(displayQuantity);
  return `${formatted} ${UNIT_DEFINITIONS[displayUnit].label}`;
}

export function unitOptionsFor(baseUnit) {
  if (baseUnit === "g") {
    return ["g", "kg"];
  }
  if (baseUnit === "ml") {
    return ["ml", "l"];
  }
  if (baseUnit === "pcs") {
    return ["pcs"];
  }
  throw new Error(`Неизвестная базовая единица "${baseUnit}".`);
}

export function unitLabel(unit) {
  const definition = UNIT_DEFINITIONS[unit];
  if (!definition) {
    throw new Error(`Неизвестная единица "${unit}".`);
  }
  return definition.label;
}
