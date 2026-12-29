# Хранение релизов Tiny Messenger

## VPS-2

Для новой версии создавайте отдельный каталог `/opt/tiny-messenger-vm2-<полный SHA коммита>`. Подключайте его через новый, следующий по порядку файл в `/etc/systemd/system/tiny-messenger-vm2.service.d/` с директивой `WorkingDirectory`. Сохраняйте предыдущие директивы в истории systemd. Используйте независимый каталог зависимостей или жёсткие ссылки. Не ссылайтесь на файлы внутри старых релизов через символические ссылки.

После переключения проверьте [здоровье сервера](https://ch-4.api.tm.ya-erm.ru/api/health) и [версию](https://ch-4.api.tm.ya-erm.ru/api/version). Для отката выберите предыдущий сохранённый каталог через новую директиву, перечитайте конфигурацию systemd и перезапустите только `tiny-messenger-vm2.service`.

Ежедневно в 06:30 МСК [таймер](../deploy/retain-tiny-messenger-vm2.timer) запускает [очистку](../deploy/retain-vm2-releases.py). Она оставляет два последних различных каталога из истории переключений. Если запущенная версия, рабочий каталог процесса или проверка здоровья расходятся с ожидаемыми, очистка прерывается. Каталоги вне истории переключений и старые установки без SHA остаются на месте.

Проверка на VPS-2 без удаления и просмотр последнего запуска

```sh
sudo python3 -I -B /usr/local/libexec/retain-vm2-releases.py
sudo journalctl -u retain-tiny-messenger-vm2.service -n 40
systemctl list-timers retain-tiny-messenger-vm2.timer
```

Для внеплановой очистки после проверки выполните `sudo systemctl start retain-tiny-messenger-vm2.service`. Не запускайте одновременно с переключением релиза.

При установке или обновлении скопируйте три файла из [deploy](../deploy) на VPS-2 и выполните из каталога с ними

```sh
sudo install -D -m 0644 retain-vm2-releases.py /usr/local/libexec/retain-vm2-releases.py
sudo install -m 0644 retain-tiny-messenger-vm2.service retain-tiny-messenger-vm2.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo python3 -I -B /usr/local/libexec/retain-vm2-releases.py
sudo systemctl enable --now retain-tiny-messenger-vm2.timer
```

## VPS-1

После переключения Docker-релиза `retain-app-releases@tiny-messenger.path` запускает отдельную серверную очистку. Она сохраняет три релиза. Проверка без удаления

```sh
sudo python3 -B /usr/local/libexec/retain-app-releases.py tiny-messenger
```
