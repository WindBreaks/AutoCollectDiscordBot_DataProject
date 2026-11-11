# Discord game activity database

A Discord bot for a single server that lets members keep a personal log of
visible Playing activities. Each record stores a Discord user ID, game name,
and start timestamp. SQLite fits this project because one bot process can use
a local file while still supporting SQL joins, foreign keys, and transactions.

## Run the SQL demonstration

With Node.js 24 or newer, run these commands in PowerShell:

```powershell
npm.cmd ci
npm.cmd run demo
```

The demo runs the same schema and event ingestion code as the bot against an
in-memory SQLite database. It creates ten synthetic sessions, reads them with a
join, updates one start time, and deletes one session. It also verifies
duplicate handling, server and opt-in filtering, a rejected foreign-key insert,
and deletion of a participant's history. The output shows expected and actual
values. Use this output in course materials.

## Connect to Discord

1. Create a bot application in the [Discord Developer Portal](https://discord.com/developers/applications).
2. Enable **Presence Intent** on the application's **Bot** page. Install the
   application in your test server with the `bot` and `applications.commands`
   scopes. The bot needs no administrator permission.
3. In Discord, enable Developer Mode and copy the test server ID. Copy
   `.env.example` to `.env`, then set `DISCORD_GUILD_ID` and `DISCORD_TOKEN` locally.
4. Run `npm.cmd start`. The bot creates the SQLite database on startup. On
   Windows it defaults to `%LOCALAPPDATA%\discord-game-activity\activity.sqlite`.
5. In the configured server, run `/activity enable`, start a game that Discord
   displays as Playing, and run `/activity history`. Repeat history after
   `/activity delete` to verify that it is empty. Replies are private to the
   invoking member.

The operator can read the local SQLite file. Keep that file and the bot token
private. For an actual deployment, publish an app privacy policy that explains
the data collected and how members can remove it, as described in the
[Discord Developer Terms](https://support-dev.discord.com/hc/en-us/articles/8562894815383-Discord-Developer-Terms-of-Service).

## Workflow

```mermaid
flowchart LR
    A[Discord presence update] --> B{Configured server and opted-in member?}
    B -->|Yes| C{New visible Playing activity?}
    C -->|Yes| D[Write game and session in one SQLite transaction]
    D --> E[Member reads their history using /activity history]
    E --> F[Member can erase their history using /activity delete]
```

A session uses the game-provided start timestamp when present. Otherwise the bot
uses the time Discord added the activity to the user's presence. The source is
stored with each row. Games must be visible to Discord and produce a presence
update while the bot is connected. The bot skips sessions that began before
opt-in and does not backfill missed activity. A game that recreates its Discord
presence during one play session can produce another row.

## ER diagram

```mermaid
erDiagram
    PARTICIPANTS ||--o{ GAME_SESSIONS : records
    GAMES ||--o{ GAME_SESSIONS : identifies
    PARTICIPANTS {
        text guild_id PK
        text user_id PK
        integer opted_in_at
    }
    GAMES {
        text name PK
    }
    GAME_SESSIONS {
        integer session_id PK
        text guild_id FK
        text user_id FK
        text game_name FK
        integer presence_created_at
        integer started_at
        text start_source
    }
```

## Data dictionary

All fields are required. Timestamps use Unix milliseconds. Discord IDs use
text so JavaScript can preserve every digit.

| Table | Column | Type | Key or constraint | Meaning |
| --- | --- | --- | --- | --- |
| participants | guild_id | TEXT | Composite PK | Discord server ID |
| participants | user_id | TEXT | Composite PK | Discord member's user ID |
| participants | opted_in_at | INTEGER | Required | Time the member first enabled logging |
| games | name | TEXT | PK, nonblank | Display name from the Playing activity |
| game_sessions | session_id | INTEGER | PK | SQLite row ID |
| game_sessions | guild_id | TEXT | Composite FK to participants | Server where the member opted in |
| game_sessions | user_id | TEXT | Composite FK to participants | Member whose activity was recorded |
| game_sessions | game_name | TEXT | FK to games.name | Game shown in Discord |
| game_sessions | presence_created_at | INTEGER | Part of unique constraint | Time Discord added the activity to the presence |
| game_sessions | started_at | INTEGER | Required | Start time from the source below |
| game_sessions | start_source | TEXT | game or presence | Whether the timestamp came from the game or presence creation |

The unique constraint covers server ID, user ID, game name, and presence
creation time. Deleting a participant cascades to their sessions. Game titles
form a shared catalog.

## Assignment materials

Use `schema.sql` for the physical database design, `database.js` for ingestion
and database setup, and `demo.js` for the SQL operations and verification
results. The assignment separately calls for an A4 PDF report and a 16:9
presentation with a live demonstration. Use synthetic IDs and game names for
the presentation, screenshots, and report.

Technical references

- [Discord activity fields](https://discord.js.org/docs/packages/discord.js/main/GatewayActivity%3AInterface)
- [Discord privileged intents](https://support-dev.discord.com/hc/en-us/articles/6207308062871-What-are-Privileged-Intents)
- [Node.js SQLite API](https://nodejs.org/api/sqlite.html)
