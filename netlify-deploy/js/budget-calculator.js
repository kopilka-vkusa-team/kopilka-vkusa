function assertPositive(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} должно быть конечным числом больше нуля.`);
  }
}

function roundMoney(value) {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error("Сумма бюджета должна быть конечной и неотрицательной.");
  }
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function calculateBudget({
  dailyBudgetPerPerson,
  people,
  days,
  scenarios,
}) {
  assertPositive(dailyBudgetPerPerson, "Бюджет на человека в день");
  assertPositive(people, "Количество людей");
  assertPositive(days, "Количество дней");
  if (!Number.isSafeInteger(people) || !Number.isSafeInteger(days)) {
    throw new Error("Количество людей и дней должно быть целым числом.");
  }
  if (!Array.isArray(scenarios)) {
    throw new Error("Сценарии покупок должны быть массивом.");
  }

  const personDays = people * days;
  const budgetLimit = dailyBudgetPerPerson * personDays;
  if (!Number.isFinite(personDays) || !Number.isFinite(budgetLimit) || budgetLimit <= 0) {
    throw new Error("Общий бюджет выходит за допустимые числовые пределы.");
  }

  return {
    personDays,
    budgetLimit: roundMoney(budgetLimit),
    scenarios: scenarios.map((scenario) => {
      if (typeof scenario.checkout !== "number" || !Number.isFinite(scenario.checkout) || scenario.checkout < 0) {
        throw new Error(`В сценарии "${scenario.name}" некорректная сумма на кассе.`);
      }
      const checkout = roundMoney(scenario.checkout);
      const remainingBudget = roundMoney(Math.max(0, budgetLimit - checkout));
      const overspend = roundMoney(Math.max(0, checkout - budgetLimit));
      return {
        ...scenario,
        budgetLimit: roundMoney(budgetLimit),
        remainingBudget,
        overspend,
        withinBudget: checkout <= budgetLimit,
        cashPerPersonPerDay: roundMoney(checkout / personDays),
        budgetUsagePercent: (checkout / budgetLimit) * 100,
      };
    }),
  };
}
