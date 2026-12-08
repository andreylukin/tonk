# Autodeploy

Pushes to `main` on GitHub deploy to this server (clanky.chat) automatically.

How it works:

- A systemd timer (`tonk-autodeploy.timer`) runs `/usr/local/sbin/tonk-autodeploy.sh` every minute.
- The script fetches `origin/main`. When it moved, it fast-forward merges that exact commit, runs `npm install` if `package-lock.json` changed, restarts the `tonk` service, then health-checks `http://127.0.0.1:3210/` (Host: clanky.chat) for up to 60 seconds.
- On any failure (merge, npm install, restart, health check) it rolls back to the previous commit, reinstalls deps if needed, restarts, and re-verifies. A commit that failed once is recorded in `/var/lib/tonk-autodeploy/broken-sha` and is not retried; the next new commit deploys as usual.
- Deploys run as root; git and npm run as the `clanky` user.
- Logs: `/var/log/tonk-autodeploy.log`

Disable autodeploy:

    sudo systemctl disable --now tonk-autodeploy.timer

Re-enable:

    sudo systemctl enable --now tonk-autodeploy.timer

Remove entirely:

    sudo systemctl disable --now tonk-autodeploy.timer
    sudo rm /etc/systemd/system/tonk-autodeploy.{service,timer} /usr/local/sbin/tonk-autodeploy.sh
    sudo systemctl daemon-reload
