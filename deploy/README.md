# Работа на Linux VPS

Действующий сервер работает на Ubuntu под пользователем `ubuntu`. Код лежит
в git-репозитории `/home/ubuntu/apps/AI_Agent_Artik`, процессы держит PM2.
Отдельного системного пользователя и systemd-службы нет. Все команды ниже
выполняются от `ubuntu` из папки проекта, без `sudo`.

## Процессы PM2

| Имя | Команда | Назначение |
| --- | --- | --- |
| `ai-agent` | `npm start` | Веб-интерфейс https://agent.orfexa.com и `/health` на порту `10000` |
| `telegram-bot` | `npm run telegram` с `DISABLE_WEB_SERVER=1` | Telegram polling, порт не занимает |

Оба процесса читают общий `.env` из папки проекта и подключаются к одной базе
PostgreSQL. `DISABLE_WEB_SERVER=1` задан в окружении процесса `telegram-bot`,
а не в `.env`: иначе веб-интерфейс тоже перестал бы слушать порт.

Один токен Telegram должен обслуживаться одним polling-процессом. Не запускай
рядом `ecosystem.config.cjs` из корня репозитория: он создаёт третий процесс
`ai-agent-artik` с тем же токеном, и бот начнёт падать с `409 Conflict`.
Перед запуском на сервере останови локальный `npm run telegram` на ПК.

## Обновление

```sh
cd ~/apps/AI_Agent_Artik
git status --short
git pull --ff-only
npm ci --omit=dev
pm2 restart ai-agent telegram-bot --update-env
```

Если `git status --short` показывает изменённые файлы кода, разберись с ними
до `git pull`. `.env`, `data/`, `exports/`, `backups/` и логи git не трогает.

## Проверка после обновления

```sh
pm2 status
pm2 logs telegram-bot --lines 30 --nostream
pm2 logs ai-agent --lines 30 --nostream
```

В логе `telegram-bot` должна быть строка `Telegram bot started. Код: v<версия>, <коммит>, …,
хост …, папка /home/ubuntu/apps/AI_Agent_Artik, PID …`, а затем «Бот работает, ждём
сообщения». Ошибки `409 Conflict` быть не должно. В Telegram отправь `/stats`: строка
«Код» должна совпадать с логом. Затем открой https://agent.orfexa.com.

## Если процессы PM2 потерялись

После переустановки PM2 или чистки списка процессов создай их заново из папки проекта:

```sh
cd ~/apps/AI_Agent_Artik
pm2 start npm --name ai-agent -- start
DISABLE_WEB_SERVER=1 pm2 start npm --name telegram-bot -- run telegram
pm2 save
pm2 startup
```

`pm2 startup` печатает команду с `sudo`. Выполни её один раз, чтобы PM2 поднимал
процессы после перезагрузки сервера.

## Перенос на новый сервер

Клонируй репозиторий в `~/apps/AI_Agent_Artik` и установи зависимости через
`npm ci --omit=dev`. Используй поддерживаемую LTS-версию Node.js (для проекта выбран Node.js 24).
Не переноси Windows `node_modules/`. Файл `/справка` для Linux лежит в
`docs/telegram-excel-guide.txt`.

Отдельно, через SSH, перенеси `.env` с правами `600` и данные: `data/`, `exports/`,
`backups/` (если существует), `memory.json` (если существует). Сохрани структуру
каталогов и имена файлов: память чатов содержит относительные пути к загрузкам.
При настроенной PostgreSQL используется та же база; без неё нужен файловый `memory.json`.
Не публикуй архив с `.env` и данными в GitHub.

Финальную копию данных делай после остановки старого экземпляра, затем создай
процессы PM2, как описано выше.

## Домен и Nginx

Nginx проксирует домен на `http://127.0.0.1:10000`. Шаблон конфигурации —
`deploy/zoriopad.com.nginx.conf`; для другого домена замени в нём `server_name`.
Для нового домена создай DNS-запись `A` на публичный IPv4 сервера, открой порты
`80` и `443`, затем:

```sh
sudo apt update
sudo apt install -y nginx certbot python3-certbot-nginx
sudo install -m 644 deploy/zoriopad.com.nginx.conf /etc/nginx/sites-available/ai-agent-artik
sudo ln -s /etc/nginx/sites-available/ai-agent-artik /etc/nginx/sites-enabled/ai-agent-artik
sudo nginx -t
sudo systemctl reload nginx
sudo certbot --nginx -d <домен> --redirect
```

В `.env` задай `WEB_APP_URL=https://<домен>` и перезапусти оба процесса с
`--update-env`. Веб-интерфейс открыт без пароля.

## Альтернатива: systemd

`deploy/ai-agent-artik.service` — запасной вариант для Telegram-бота без PM2:
служба от отдельного пользователя `ai-agent` в `/opt/ai-agent-artik`. На
действующем сервере она не используется. Не включай её одновременно с процессом
`telegram-bot` в PM2.

## Возврат на ПК

Останови процессы на сервере, скопируй новые загрузки и файловую память обратно,
затем запускай локальный экземпляр:

```sh
pm2 stop ai-agent telegram-bot
pm2 save
```
