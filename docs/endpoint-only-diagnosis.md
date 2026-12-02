# Диагностика PostgreSQL endpoint check

## Запрошенная проверка

Нужно было подключиться только через `TEST_ADMIN_DATABASE_URL`, выполнить
read-only SELECT:

```sql
SELECT current_database(),
       session_user,
       inet_server_addr()::text,
       inet_server_port();
```

и записать фактические JS-типы и значения `target.server_address` и
`target.server_port`, полученные драйвером `pg`.

## Результат попытки

**Фактические значения из `TEST_ADMIN_DATABASE_URL` не получены.** В доступном
PowerShell-процессе все три переменные `TEST_DATABASE_URL`,
`TEST_ADMIN_DATABASE_URL` и `TEST_ROLLBACK_DATABASE_URL` отсутствовали. Запуск
только PostgreSQL integration test завершился как skipped с сообщением о
необходимости `TEST_DATABASE_URL` и `TEST_ADMIN_DATABASE_URL`; подключения и
SQL-запроса при этом не произошло.

В активном окне VS Code интегрированный терминал отображался завершившимся:
интерфейс показывал `Relaunch Terminal`, а не работающую сессию PowerShell.
Поэтому выполнить запрос в заявленном текущем терминале с его переменными не
удалось. Значения переменных, URL и пароли не выводились.

Отдельный безпарольный probe к локальному адресу также завершился до получения
SQL-результата; он не использовал `TEST_ADMIN_DATABASE_URL` и не позволяет
сделать вывод о значениях в целевом тестовом соединении. Других подключений и
повторных попыток не выполнялось.

## Что подтверждено без подключения

Проверен локальный default text parser установленного `pg` для PostgreSQL type
OID 23 (`int4`), который возвращает `inet_server_port()`:

| Значение PostgreSQL | JS-тип | JS-значение |
|---|---|---:|
| `5432` | `number` | `5432` |

Текущая проверка endpoint принимает только адреса `127.0.0.1` и `::1`, а порт
нормализует из числа или строки десятичных цифр и сравнивает с `5432`. Поэтому
строка `"5432"` сама по себе больше не объясняет продолжающийся отказ. Если
фактический результат того же соединения — адрес `127.0.0.1` (или `::1`) и порт
`5432` (число либо строка), условие endpoint validation должно пройти.

## Заключение о причине

**Точную runtime-причину установить не удалось:** фактический объект `target`
от драйвера `pg` в интеграционном тесте недоступен без работающего терминала с
`TEST_ADMIN_DATABASE_URL`. Вывод `psql` подтверждает endpoint только для
соединения `psql`; он не доказывает, что в тесте использовалось то же соединение
и те же возвращённые `inet_server_addr()`/`inet_server_port()`.

С учётом уже выполненной нормализации порта, остаётся проверить точное значение
`server_address` в соединении теста. Проверка адреса намеренно остаётся строгой:
адрес, отличный от `127.0.0.1` и `::1`, не принимается. Без реального результата
нельзя безопасно определить, требуется ли изменение allowlist или причина в
другой конфигурации соединения.

## Безопасная команда для повтора в работающем терминале VS Code

После восстановления терминала и настройки `TEST_ADMIN_DATABASE_URL` можно
выполнить следующий одноразовый read-only probe. Он подключается только к
указанному URL, выполняет один SELECT и печатает только database/login,
endpoint-значения и их JS-типы. Полный URL и пароль не печатаются.

```powershell
@'
import { Client } from "pg";

const client = new Client({
  connectionString: process.env.TEST_ADMIN_DATABASE_URL,
});
let connected = false;
try {
  await client.connect();
  connected = true;
  const { rows } = await client.query(`
    SELECT current_database() AS database_name,
           session_user AS login_role,
           inet_server_addr()::text AS server_address,
           inet_server_port() AS server_port
  `);
  const target = rows[0];
  console.log(JSON.stringify({
    database: target.database_name,
    login: target.login_role,
    server_address: { type: typeof target.server_address, value: target.server_address },
    server_port: { type: typeof target.server_port, value: target.server_port },
  }, null, 2));
} catch (error) {
  console.error(JSON.stringify({
    connectionSucceeded: false,
    errorName: error.name,
    errorCode: error.code ?? null,
  }));
  process.exitCode = 1;
} finally {
  if (connected) {
    await client.end();
  }
}
'@ | node --input-type=module
```

При повторной диагностике следует сравнить напечатанные `server_address` и
`server_port` с allowlist/портом, используемыми `hasExpectedLocalEndpoint()`.
Для диагностики не нужны migration URL, rollback URL, запуск тестового набора,
migration runner или seed.

## Изменения и ограничения

- Этот отчёт — единственный новый файл для данной попытки.
- Временные диагностические изменения в исходниках удалены; endpoint validation
  оставлена без ослабления.
- SQL, миграции, роли, права, пароли и базы данных не изменялись.
- Не запускались миграции, seed, `npm.cmd test` или
  `npm.cmd run test:db:required`.
- PostgreSQL metadata из целевого соединения остаётся неподтверждённой до
  выполнения probe в действующей сессии с доступным `TEST_ADMIN_DATABASE_URL`.
