# Запуск (один раз)
1. Firebase Console → проект fastboter-26070 → включить **Authentication** (Sign-in method не нужен, custom token работает сам), **Firestore** (Native mode) и перейти на тариф **Blaze** (нужен для Cloud Functions).
2. `npm i -g firebase-tools && firebase login && cd plates && firebase use fastboter-26070`
3. Токен бота из @BotFather (НЕ вставлять в код): `firebase functions:secrets:set BOT_TOKEN`
4. `cd functions && npm i && cd ..`
5. `firebase deploy` (functions + rules + hosting). Получите ссылку https://fastboter-26070.web.app
6. @BotFather → /newapp (или Menu Button) → указать эту ссылку.
