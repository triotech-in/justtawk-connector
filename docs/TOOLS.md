# Tools

All paths are under `JT_API_BASE` (`https://app.justtawk.ae/apis`). "Needs" is the JustTawk permission the person must already have; JustTawk enforces it, not the connector. Change tools are only offered when the person ticked "Allow changes" at sign-in.

## Account

| Tool | What it does | JustTawk calls |
|---|---|---|
| `whoami` | Which account is connected, read-only or not, when the sign-in ends | none |

## Projects (PM)

| Tool | What it does | JustTawk calls | Needs |
|---|---|---|---|
| `pm_my_work` | My open, overdue, due-today and sprint issues; issues I reported | `GET /pm/my-work`, `GET /pm/meta` | PM module enabled |
| `pm_list_projects` | Projects I can see | `GET /pm/projects` | `project.browse` |
| `pm_search_issues` | Filter by project, assignee, status, type, priority, text, overdue, updated since | `GET /pm/issues?query=` | `issue.view` per project |
| `pm_get_issue` | Details, description, recent comments, available status moves | `GET /pm/issues/:key`, `…/comments`, `…/transitions` | `issue.view` |
| `pm_project_overview` | Project overview and health | `GET /pm/projects/:key/overview`, `…/health` | `project.view` |
| `pm_list_people` | Assignable people | `GET /pm/projects/:key/assignees` or `/pm/meta` | `project.view` |
| `pm_create_board` ✎ | New board: private Kanban project with the given columns | `POST /pm/projects`, `PUT /pm/workflows/:id`, `PATCH /pm/boards/:id`, `POST /pm/config/statuses` | `project.create`, PM settings for new statuses |
| `pm_create_issue` ✎ | New issue (type, description, priority, assignee, due date, parent, labels) | `POST /pm/projects/:key/issues` | `issue.create` (+ `issue.assign` to assign others) |
| `pm_update_issue` ✎ | Summary, description, priority, due date, labels, story points, flag | `PATCH /pm/issues/:key` (with `rev`) | `issue.update` |
| `pm_move_issue` ✎ | Move through the workflow, optional comment/resolution | `POST /pm/issues/:key/transitions` | `issue.transition` + workflow rules |
| `pm_assign_issue` ✎ | Assign to me / someone / nobody | `PATCH /pm/issues/:key` | `issue.assign` (self-assign allowed by JustTawk rules) |
| `pm_add_comment` ✎ | Comment (optionally internal) | `POST /pm/issues/:key/comments` | `issue.comment` |
| `pm_attach_file` ✎ | Attach a file through a one-time upload link (`POST /upload/:id` on the connector) | `POST /pm/issues/:key/attachments` | `issue.attach` |
| `pm_log_work` ✎ | Log time ("1h 30m") | `POST /pm/issues/:key/worklogs` | `issue.worklog` |

### More project tools

| Tool | What it does | JustTawk calls | Needs |
|---|---|---|---|
| `pm_daily_summary` | Changes since a time (default 24 h), by issue and person; marks connector changes | `GET /pm/projects/:key/activity` | `project.view` |
| `pm_board` | Board columns, counts, WIP, top cards | `GET /pm/projects/:key/boards`, `GET /pm/boards/:id/issues` | `board.view` |
| `pm_sprints` | Active sprints with progress, or all sprints of a project | `GET /pm/sprints/active`, `GET /pm/projects/:key/sprints` | `sprint.view` |
| `pm_sprint_issues` ✎ | Add/remove issues in a sprint | `POST /pm/sprints/:id/issues` | `sprint.update` |
| `pm_create_subtask` ✎ | Sub-task under an issue | `POST /pm/projects/:key/issues` (parentId) | `issue.create` |
| `pm_link_issues` ✎ | Link issues (blocks, relates to, ...) | `POST /pm/issues/:key/links` | `issue.link` |
| `pm_watch_issue` ✎ | Watch / unwatch | `POST`/`DELETE /pm/issues/:key/watch` | `issue.view` |

### Planning and reports

| Tool | What it does | JustTawk calls |
|---|---|---|
| `pm_backlog` | Open sprints and backlog in rank order with points/hours | `GET /pm/projects/:key/backlog` |
| `pm_sprint_report` | Completion, burndown, burnup or planning for a sprint | `GET /pm/sprints/:id/{completion,burndown,burnup,planning}` |
| `pm_report` | Project Reports: project, issues, sprint, burndown, velocity, release, workload, time, bugs, completion | `GET /pm/reports/:name` |
| `pm_board_metrics` | velocity, cycle-time, lead-time, throughput, wip, aging-items, cumulative-flow, control-chart | `GET /pm/boards/:id/:metric` |
| `pm_roadmap` | Epics and milestones with progress | `GET /pm/projects/:key/roadmap`, `/milestones` |
| `pm_releases` | Versions with status and progress | `GET /pm/projects/:key/versions` |
| `pm_issue_history` | Every change on an issue + time logged | `GET /pm/issues/:key/history`, `/worklogs` |
| `pm_dashboards` | Dashboards and their widget numbers | `GET /pm/dashboards`, `/:id`, `/:id/widgets/:wid` |
| `pm_saved_filters` | List saved filters, run one | `GET /pm/filters`, `POST /pm/issues/search` |
| `pm_discussion` | Project discussion messages | `GET /pm/projects/:key/discussion` |
| `pm_project_files` | Files in a project | `GET /pm/projects/:key/files` |
| `pm_manage_sprint` ✎ | Create, edit, start, complete (open work → backlog / next / new / named sprint), cancel, duplicate | `/pm/projects/:key/sprints`, `/pm/sprints/:id[/start|/complete|/cancel|/duplicate]` |
| `pm_rank_issues` ✎ | Reorder the backlog, optionally into a sprint | `POST /pm/projects/:key/rank` |
| `pm_manage_release` ✎ | Create, edit, add issues, release (never forced unless asked), archive | `/pm/projects/:key/versions`, `/pm/versions/:id[/release]`, `POST /pm/issues/bulk` |
| `pm_manage_milestone` ✎ | Create or edit a milestone | `/pm/projects/:key/milestones`, `PATCH /pm/milestones/:id` |
| `pm_bulk_update` ✎ | One change to many issues: assign, priority, sprint, labels, flag, due date, story points, epic, archive | `POST /pm/issues/bulk` |
| `pm_clone_issue` ✎ | Copy an issue | `POST /pm/issues/:key/clone` |
| `pm_post_discussion` ✎ | Post in project discussion | `POST /pm/projects/:key/discussion` |

## Helpdesk

| Tool | What it does | JustTawk calls | Needs |
|---|---|---|---|
| `hd_list_tickets` | Views: mine, unassigned, open, overdue, escalated, pending, resolved, closed, all | `GET /helpdesk/tickets` | `tickets.view` |
| `hd_get_ticket` | Ticket and conversation | `GET /helpdesk/tickets/:id`, `…/messages` | `tickets.view` |
| `hd_add_note` ✎ | Internal note (customer not emailed) | `POST /helpdesk/tickets/:id/notes` | internal notes |
| `hd_reply_to_customer` ✎ 🌐 | Reply sent to the customer; requires `send_to_customer: true` | `POST /helpdesk/tickets/:id/reply` | `tickets.reply` |
| `hd_set_status` ✎ | Change status | `POST /helpdesk/tickets/:id/status` | per-status permission |
| `hd_assign_ticket` ✎ | Assign to an agent / nobody | `POST /helpdesk/tickets/:id/assign` | `tickets.assign` or `tickets.update` |

✎ = changes data (hidden on read-only connections). 🌐 = reaches people outside the company.

## Deliberately excluded

Deleting anything; project, board, workflow, automation, settings and user administration; dashboards and saved filters are read-only; WhatsApp; attendance, roster and HR sync.
