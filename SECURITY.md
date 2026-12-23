# Security

BotLeash holds what an AI agent's browser tries to send until a person says yes. If you find a way past it, please tell us privately first, so there is a fix before there is a recipe.

## Report a hole

Use [**Report a vulnerability**](https://github.com/StuBot69/botleash/security/advisories/new). Only you and the maintainer can see it. Please don't open a public issue or pull request for a hole that isn't fixed yet.

It helps to include:

- which browser (Camoufox or Chrome), its version, and your system
- what the page or agent does, step by step
- what got out, and whether a pop-up appeared
- your settings, if you changed any

Test on your own machine with pretend sites and made-up details. A public test card number such as `4242 4242 4242 4242` is fine. Never send real card numbers, passwords or keys, yours or anyone else's.

## What happens next

We try each report against a pretend site. If it's real, we fix it, add a test that fails without the fix, and publish the details together with the fix. We'll credit you if you'd like. This is a small project, so there is no bounty and no promised reply time.

## What counts

- Something is sent, paid or changed without a yes.
- One yes lets through something the person wasn't shown.
- A page or an agent can answer its own question, or switch the gate off.
- A listed private detail ends up in a log, a pop-up or an error message.

Already known: everything under [Honest limits](README.md#honest-limits). A cheap way to close one of those is very welcome, as an ordinary issue.

Holes in the browser server that have nothing to do with the gate may belong to [the project BotLeash is built on](README.md#built-on). If you're not sure, report it here.

## Which version

Fixes go into the newest version only. Update, then restart the server: a gate that is already running keeps its old code.
