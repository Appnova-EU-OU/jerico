# Prioritize Jira work with a scheduled persona

[All tutorials](README.md) · [Back to Jerico](../../README.md)

[![Tutorial 12 preview](../media/tutorials/12-prioritize-jira-with-persona.webp)](../media/tutorials/12-prioritize-jira-with-persona.mp4)

**[Watch / download the MP4](../media/tutorials/12-prioritize-jira-with-persona.mp4)** · 0:20 · Official short recording

[EN captions](../media/tutorials/12-prioritize-jira-with-persona.en.vtt) · [TR captions](../media/tutorials/12-prioritize-jira-with-persona.tr.vtt)

> Create a persona that ranks your Jira issues from two Teams chats, schedule a 9 AM brief, and see how a new message changes its ranking.

Source: https://jerico.appnova.io/guide/tutorials/prioritize-jira-with-persona
Tutorial 12 of the Jerico tutorials (https://jerico.appnova.io/guide/tutorials).

_This tutorial replays a recorded demo project (Orbit Studio). Names, issue numbers, models and figures are illustrative._

A persona is a reusable agent with its own system prompt. In this tutorial you create a Jira Prioritizer that ranks your assigned Jira issues using two selected Teams chats, and you ask it to give a source for each recommendation. On Thursday it puts ORB-51 first, because a customer demo needs correct export totals.

You then schedule the same brief as a daily duty at 9 AM. On Friday the scheduled task launches the persona on the project machine, it checks for new messages and issue updates, and the brief arrives in the Duty Inbox.

A new Orchestrator session checks the project history, recalls Thursday’s decision and reads the new report: the demo moved to Monday and Finance needs billing sync today. Jerico suggests starting with ORB-58 and asks before it begins.

## Steps

### 1. Set the scope

Rank your Jira tasks using two selected Teams chats.

### 2. Limit the sources

Use assigned issues and two chats. Ask for a source for each recommendation.

### 3. Thursday’s priority

A customer demo needs correct export totals. Fix ORB-51 first.

### 4. A 9 AM brief

The same agent checks Jira and Teams every morning and sends its ranking to Duty Inbox.

### 5. Friday morning

At 9 AM the scheduled task launches Jira Prioritizer on the project machine.

### 6. Refresh the list

The agent checks for new messages and issue updates.

### 7. Brief delivered

The report is ready in Duty Inbox.

### 8. Start a new session

Jerico checks the project history before reading the new report.

### 9. Recall Thursday

Yesterday ORB-51 came first because of a demo. That issue is still open.

### 10. A new blocker

The customer demo moved to Monday. Finance needs billing sync today.

### 11. Start with ORB-58

Jerico now suggests restoring billing sync and asks before starting.

## Transcript

Ask a persona to rank your open Jira issues. Limit the context to two selected Teams chats. Which task is blocking the team? Thursday’s priority is export totals for a customer demo. Schedule the same brief for 09:00 each morning. On Friday the persona checks Jira and Teams again. A new session checks yesterday’s decision. The demo moved. Finance is blocked. Jerico asks to start ORB-58.

## FAQ

### Can I schedule work or use MCP?

Yes. A scheduled duty can prepare a daily brief from assigned Jira issues and selected Teams conversations. An orchestrator connected through the Model Context Protocol (MCP) can assign tasks, inspect progress and coordinate workers.
