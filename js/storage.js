import { isSupportedUnit } from "./units.js";

export const STORAGE_KEY = "kopilka-vkusa.state.v1";

export function createDefaultState() {
  return {
    schemaVersion: 1,
    settings: {
      dailyBudgetPerPerson: 1000,
      people: 2,
      days: 7,
    },
    pantry: [],
    menu: null,
  };
}

function assertPositiveNumber(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} должно быть конечным числом больше нуля.`);
  }
}

function validateState(state) {
  if (state === null || typeof state !== "object" || Array.isArray(state)) {
    throw new Error("Сохранённые данные должны быть объектом.");
  }
  if (state.schemaVersion !== 1) {
    throw new Error("Версия сохранённых данных не поддерживается.");
  }
  if (state.settings === null || typeof state.settings !== "object" || Array.isArray(state.settings)) {
    throw new Error("В сохранённых данных отсутствуют настройки плана.");
  }

  assertPositiveNumber(state.settings.dailyBudgetPerPerson, "Бюджет на человека в день");
  for (const key of ["people", "days"]) {
    const value = state.settings[key];
    assertPositiveNumber(value, key === "people" ? "Количество людей" : "Количество дней");
    if (!Number.isSafeInteger(value)) {
      throw new Error(`${key} должно быть целым числом.`);
    }
    if (key === "days" && value > 31) {
      throw new Error("План можно составить максимум на 31 день.");
    }
  }
  if (!Array.isArray(state.pantry)) {
    throw new Error("Список домашних запасов должен быть массивом.");
  }
  for (const item of state.pantry) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("Запись домашнего запаса должна быть объектом.");
    }
    if (typeof item.productId !== "string" || item.productId.trim() === "") {
      throw new Error("У домашнего запаса должен быть productId.");
    }
    assertPositiveNumber(item.quantity, `Количество запаса "${item.productId}"`);
    if (!isSupportedUnit(item.unit)) {
      throw new Error(`Неизвестная единица измерения запаса "${item.productId}".`);
    }
  }

  const menu = state.menu === undefined ? null : state.menu;
  if (menu !== null) {
    if (!Array.isArray(menu)) {
      throw new Error("Сохранённое меню должно быть массивом или null.");
    }
    const seenDays = new Set();
    for (const menuDay of menu) {
      if (
        menuDay === null ||
        typeof menuDay !== "object" ||
        !Number.isSafeInteger(menuDay.day) ||
        menuDay.day <= 0 ||
        seenDays.has(menuDay.day)
      ) {
        throw new Error("В сохранённом меню найден некорректный или повторный день.");
      }
      seenDays.add(menuDay.day);
      if (menuDay.meals === null || typeof menuDay.meals !== "object") {
        throw new Error(`Для дня ${menuDay.day} отсутствуют выбранные блюда.`);
      }
      for (const mealType of ["breakfast", "lunch", "dinner"]) {
        const recipeId = menuDay.meals[mealType];
        if (typeof recipeId !== "string" || recipeId.trim() === "") {
          throw new Error(`Для дня ${menuDay.day} не выбрано блюдо "${mealType}".`);
        }
      }
    }
  }
  return { ...state, menu };
}

export function loadState() {
  let serializedState;
  try {
    serializedState = localStorage.getItem(STORAGE_KEY);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Не удалось прочитать данные из LocalStorage (${detail}).`);
  }
  if (serializedState === null) {
    return createDefaultState();
  }

  let state;
  try {
    state = JSON.parse(serializedState);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Не удалось прочитать сохранённые данные (${detail}).`);
  }
  return validateState(state);
}

export function saveState(state) {
  const validatedState = validateState(state);
  const serializedState = JSON.stringify(validatedState);
  try {
    localStorage.setItem(STORAGE_KEY, serializedState);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Не удалось сохранить данные: LocalStorage недоступен или переполнен (${detail}).`);
  }
}
