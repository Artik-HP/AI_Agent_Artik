// Одно-процессная схема PM2 (Telegram и веб в одном процессе) для хостинга без
// отдельных процессов. На действующем VPS НЕ используется: там работают процессы
// ai-agent и telegram-bot из deploy/README.md. Запуск этого файла рядом с ними
// создаёт второй polling с тем же токеном и приводит к 409 Conflict.
module.exports = {
  apps: [
    {
      name: "ai-agent-artik",
      script: "index.js",
      args: "--telegram",
      autorestart: true,
      min_uptime: "10s",
      max_restarts: 20,
      exp_backoff_restart_delay: 1000,
      env: {
        NODE_ENV: "production"
      }
    }
  ]
};
