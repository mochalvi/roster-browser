# Security Policy

## Supported versions

Only the [latest release](https://github.com/mochalvi/roster-browser/releases/latest)
of Roster Browser receives fixes. Update before reporting.

## Reporting a vulnerability

Please do not post vulnerability details in a public issue, discussion or pull
request.

Open an issue titled **"Security contact"** with no technical details. The
maintainer will reply with a private way to share the report. Include, once you
are in private contact:

- the Roster version and operating system,
- what an attacker can do and the steps to reproduce it,
- any proof of concept.

You will get an answer within a few days. Please give the fix time to ship
before you publish anything.

## Scope

Roster stores Google sessions, cookies and proxy settings on your own computer
and in `.roster` export files. Issues that expose that data to another user,
process or machine are in scope. Problems in the upstream
[Donut Browser](https://github.com/zhom/donutbrowser) engine or in Wayfern can
be reported to those projects too.
