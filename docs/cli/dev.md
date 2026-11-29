# `alphaavatar dev`

Run the AlphaAvatar Host for development.

```bash
ENV_FILE=.env.dev alphaavatar dev [<bundle> | <file>] [KEY=VALUE ...]
```

Same as [`alphaavatar start`](start.md), except:

- DEBUG logging.
- The health server uses any free port.

- It runs the runtime alone: no management service, and no Host for other commands to reach.

It does not watch files or reload code.
