## Step: deploy

Pull request {{pr}} is merged. Deploy `{{name}}` from the updated `{{baseRef}}` and test it live. Target: **{{target}}**. This answer is the owner's confirmation for the subdomain and its DNS record.

- Read `~/.agents/hetzner-server.md` first and follow the `vps-deploy` skill. The server is shared with other live apps: look before changing, one nginx server block for this subdomain, the app bound to 127.0.0.1.
- A project already deployed: redeploy the way the project memory's `knowledge.md` describes.
- A first deploy: set it up for the target above (the subdomain under {{subdomain_root}}, and a login in front when the target says so), and record in `knowledge.md` how it was deployed, for the next run.
- Then test the live URL end to end with realistic requests, as a new user would: every changed page, desktop and phone width, a clean console.

Return `status` ("live" or "failed"), the live `url`, and a `summary` of what was deployed, what was tested on the live site, and anything not tested.
