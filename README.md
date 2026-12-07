# OpenAI Limits для OpenCode

Плагин для **OpenCode 2.4.5**: показывает имя активного аккаунта OpenAI, шкалы использованной квоты, проценты и время до сброса в конце боковой панели. Обновляется раз в минуту и при переключении аккаунта.

Шкалы поддерживают **legacy Codex OAuth** (browser/device code). Новый вход **Sign in with ChatGPT** не предоставляет API квоты — для него отображаются имя и `Usage unavailable`. Внутренний API лимитов может измениться.

## Установка из GitHub

Нужны Git, **Node.js 26.4+** и npm. На устройстве, где работает **сервер OpenCode**, выполните:

```sh
git clone https://github.com/MaxDudkov/OpencodeAILimits.git
cd OpencodeAILimits
npm ci --ignore-scripts
pwd
```

Добавьте путь, выведенный `pwd`, в массив `plugins` файла `opencode.json` или `opencode.jsonc` на стороне сервера, сохранив остальные настройки:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/absolute/path/to/OpencodeAILimits"]
}
```

В OpenCode выполните `/reload`, выберите аккаунт OpenAI через `/connect` и откройте боковую панель сессии. При удалённом подключении используются аккаунты сервера, а не устройства с TUI. Публикация пакета в npm не требуется.

Для обновления выполните в каталоге плагина:

```sh
git pull --ff-only
npm ci --ignore-scripts
```

Затем выполните `/reload` в OpenCode.
