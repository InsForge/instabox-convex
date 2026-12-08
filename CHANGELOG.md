# Changelog

## Unreleased

- `desktopLink` starts the sandbox's desktop before it makes the link. Before, a link to a desktop that was not
  running only showed "Connecting...". When instabox has nothing to start (the desktop is not installed), it
  throws with instabox's hint and makes no link.

## 0.1.0

- First release: create (retry-safe per `(ownerId, key)`), refresh, pause, resume, stop, fork, destroy;
  exec, background jobs, files, public ports and a desktop link. A settle loop keeps the reactive record live.
