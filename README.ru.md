<p align="center"><img src="assets/logo.svg" alt="" width="96"></p>
<h1 align="center">AUREL</h1>
<p align="center">Быстрый и красивый файловый менеджер для Windows.<br>Полноценная замена Проводника на Rust, Tauri и React.</p>
<p align="center">
  <a href="https://github.com/cldwarr/AUREL/releases/latest"><img src="https://img.shields.io/github/v/release/cldwarr/AUREL?style=flat-square&label=release&color=0a84ff" alt="Release"></a>
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011-5b6b82?style=flat-square" alt="Windows 10 | 11">
  <img src="https://img.shields.io/badge/Rust-Tauri%202-5b6b82?style=flat-square" alt="Rust, Tauri 2">
</p>
<p align="center"><a href="https://github.com/cldwarr/AUREL/releases/latest"><b>Скачать для Windows</b></a></p>
<p align="center"><a href="README.md">English</a> · <b>Русский</b></p>

<p align="center"><img src="docs/screenshots/ru/main.webp" alt="AUREL" width="920"></p>

## Установка

Скачайте `AUREL_…_x64-setup.exe` из [последнего релиза](https://github.com/cldwarr/AUREL/releases/latest) и запустите: права администратора не нужны. Дальше AUREL обновляется сам (Настройки → Обновления). Установщик не подписан платным сертификатом, поэтому Windows SmartScreen может спросить: **Подробнее → Выполнить в любом случае**.

## Всё на своих местах

Один спокойный ряд кнопок, имя папки в заголовке, простая боковая панель, список в полоску: кто знает Finder, тот уже знает AUREL. Папки раскрываются прямо в списке клавишей <kbd>→</kbd>, на путь внизу можно бросать файлы, у съёмных дисков есть кнопка извлечения. От Проводника остались буквы дисков, контекстное меню Windows, путь, который можно ввести, и <kbd>F2</kbd>.

<p align="center"><img src="docs/screenshots/ru/dark.webp" alt="Список с раскрытой папкой и панелью просмотра, тёмная тема" width="860"></p>

## Ваша боковая панель

Закрепите любую папку: из её меню, кнопкой **+** у раздела или просто бросив её между другими. Добавляйте свои разделы и перетаскивайте их, «Избранное», «Расположения» и «Теги» в удобном порядке.

## Markdown как он должен выглядеть

<kbd>Пробел</kbd> на файле `.md` показывает страницу: заголовки, таблицы, списки дел, код, картинки рядом с файлом. **Страница / Исходник** или <kbd>Ctrl</kbd>+<kbd>U</kbd> переключает на текст и обратно. Так же в панели просмотра и в Галерее.

<p align="center"><img src="docs/screenshots/ru/markdown.webp" alt="Файл Markdown в быстром просмотре" width="860"></p>

## Ваши цвета

Mica подкрашивает окно цветом обоев; есть также «Прозрачный» и «Сплошной». Десять цветовых схем, светлая и тёмная тема, любой акцент и цвет папок.

<p align="center"><img src="docs/screenshots/ru/settings.webp" alt="Настройки: темы, цветовые схемы, акцент" width="860"></p>

## Две панели и много окон

Перетаскивайте вкладки: меняйте местами, переносите в другую панель, вытаскивайте из окна в новое и возвращайте обратно. Если вкладка одна, ею служит имя папки вверху: просто возьмитесь за него.

<p align="center"><img src="docs/screenshots/ru/dual.webp" alt="Две панели и много окон" width="860"></p>

## Быстрый переход

<kbd>Ctrl</kbd>+<kbd>K</kbd> открывает одну строку для всего: вкладки, места, недавние файлы, команды, введённый путь и файлы из индекса. Клавиши можно выбрать свои в настройках и вызывать строку из любой программы.

<p align="center"><img src="docs/screenshots/ru/palette.webp" alt="Быстрый переход" width="860"></p>

## Переименование пачкой

Замена, добавление, нумерация, регистр, регулярные выражения и предпросмотр каждого нового имени. Ничего не перезаписывается молча.

<p align="center"><img src="docs/screenshots/ru/rename.webp" alt="Переименование пачкой" width="860"></p>

## Что умеет

| | |
| --- | --- |
| **Виды** | Значки, Список, Колонки, Галерея и Компактный список, плавно и при 100 000 файлов в папке; папки раскрываются на месте |
| **Вкладки и окна** | Перестановка, вынос в окно и возврат, две панели, восстановление при запуске |
| **Файлы** | Очередь копирования и переноса с паузой и вопросами о конфликтах; настоящие Корзина, буфер обмена, «Поделиться» и контекстное меню Windows |
| **Поиск** | Свой мгновенный индекс или [Everything](https://www.voidtools.com/), если он запущен; фильтры по типу, размеру и дате; поиск внутри файлов |
| **Просмотр** | Быстрый просмотр по <kbd>Пробелу</kbd>, панель просмотра, ZIP как папки |
| **Порядок** | Цветные теги, цвета папок, поиск дубликатов, размеры папок |
| **Windows** | Телефоны и камеры, сеть, права и потоки NTFS, по желанию менеджер файлов по умолчанию |
| **Языки** | Русский и английский |

## Клавиши

| Клавиши | Действие |
| --- | --- |
| <kbd>Ctrl</kbd>+<kbd>K</kbd> | Быстрый переход (клавиши можно сменить) |
| <kbd>Ctrl</kbd>+<kbd>T</kbd> / <kbd>Ctrl</kbd>+<kbd>W</kbd> | Новая вкладка / закрыть вкладку |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> | Вернуть закрытую вкладку |
| <kbd>Пробел</kbd> | Быстрый просмотр |
| <kbd>Ctrl</kbd>+<kbd>U</kbd> | Markdown: страница / исходник |
| <kbd>→</kbd> / <kbd>←</kbd> | Раскрыть / свернуть папку в списке |
| <kbd>Ctrl</kbd>+<kbd>L</kbd> | Ввести путь |
| <kbd>F2</kbd> | Переименовать (несколько файлов — пачкой) |
| <kbd>Ctrl</kbd>+<kbd>1</kbd> … <kbd>5</kbd> | Сменить вид |
| <kbd>Ctrl</kbd>+<kbd>колёсико</kbd> | Размер значков |
| <kbd>Ctrl</kbd>+<kbd>,</kbd> | Настройки |

## Сборка

Нужны Windows 10 или 11, Rust (stable, MSVC), Node 20+ и WebView2.

```sh
npm install
npx tauri dev                 # разработка
npx tauri build --no-bundle   # → target/release/aurel.exe
cargo test --workspace        # тесты Rust
```

В [DEVELOPMENT.md](DEVELOPMENT.md) записано, что готово, что проверено и что нет. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) описывает устройство. Оба файла на английском.

## Благодарности

Основа: [Tauri](https://tauri.app), [React](https://react.dev), значки [Lucide](https://lucide.dev) и [TanStack Virtual](https://tanstack.com/virtual). Картинки на скриншотах нарисованы для этой страницы.
