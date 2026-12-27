# JustTawk connector for Claude

A [Model Context Protocol](https://modelcontextprotocol.io) server that lets Claude work with JustTawk: project issues and support tickets.

You run your own copy, on your own computer or server. It talks only to the JustTawk address in your settings and to the Claude client you connect.

Every action runs **as the person who signed in**, with their own JustTawk account. JustTawk's role and permission checks decide what they can see and change.

## Set up

| I want to use it from | Follow |
|---|---|
| Claude Code on one computer | [Own computer](docs/SELF-HOSTING.md#own-computer) |
| claude.ai, the Claude apps, or a team | [Server](docs/SELF-HOSTING.md#server) |

## What it can do

The default is project management tools only. Set `ENABLED_MODULES` in `.env` to add `helpdesk`. Full list: [docs/TOOLS.md](docs/TOOLS.md).

Some tools email people or message customers (such as replying to tickets). Claude asks before running a change; read what it says it will do.

The helpdesk tools have had little or no testing against real data. Try them on test records first.

## Your data

What you read through the connector is sent to Anthropic as part of your Claude conversation. Check that your organisation allows this.

## Develop

```bash
npm ci
npm test          # no network or database needed
npm run typecheck
npm run build
```

More: [architecture](docs/ARCHITECTURE.md), [security](docs/SECURITY.md).
