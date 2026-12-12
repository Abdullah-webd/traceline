# Demo seeder

Fills an empty Bitbucket workspace with the five demo services and their merged pull requests, taken from `evals/world`. It is a separate Forge app because creating repositories needs admin rights that Traceline itself must not have. Uninstall it when you are done.

1. `npm install --no-workspaces && node build-world.ts`
2. `forge register`, then set a random key of at least 32 characters with `forge variables set --encrypt --read-secret-value SEED_KEY`
3. `forge deploy`, `forge install --product Bitbucket`, `forge webtrigger create -f seed`
4. POST `{"workspace": "...", "repo": "payments-api"}` for each repository, then `{"workspace": "...", "change": "pay-readme"}` for each change in order, with the key in the `x-seed-key` header.
