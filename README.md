<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://nestjs.com/img/logo-small.svg" width="120" alt="Nest Logo" /></a>
</p>

[circleci-image]: https://img.shields.io/circleci/build/github/nestjs/nest/master?token=abc123def456
[circleci-url]: https://circleci.com/gh/nestjs/nest

  <p align="center">A progressive <a href="http://nodejs.org" target="_blank">Node.js</a> framework for building efficient and scalable server-side applications.</p>
    <p align="center">
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/v/@nestjs/core.svg" alt="NPM Version" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/l/@nestjs/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/dm/@nestjs/common.svg" alt="NPM Downloads" /></a>
<a href="https://circleci.com/gh/nestjs/nest" target="_blank"><img src="https://img.shields.io/circleci/build/github/nestjs/nest/master" alt="CircleCI" /></a>
<a href="https://discord.gg/G7Qnnhy" target="_blank"><img src="https://img.shields.io/badge/discord-online-brightgreen.svg" alt="Discord"/></a>
<a href="https://opencollective.com/nest#backer" target="_blank"><img src="https://opencollective.com/nest/backers/badge.svg" alt="Backers on Open Collective" /></a>
<a href="https://opencollective.com/nest#sponsor" target="_blank"><img src="https://opencollective.com/nest/sponsors/badge.svg" alt="Sponsors on Open Collective" /></a>
  <a href="https://paypal.me/kamilmysliwiec" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg" alt="Donate us"/></a>
    <a href="https://opencollective.com/nest#sponsor"  target="_blank"><img src="https://img.shields.io/badge/Support%20us-Open%20Collective-41B883.svg" alt="Support us"></a>
  <a href="https://twitter.com/nestframework" target="_blank"><img src="https://img.shields.io/twitter/follow/nestframework.svg?style=social&label=Follow" alt="Follow us on Twitter"></a>
</p>
  <!--[![Backers on Open Collective](https://opencollective.com/nest/backers/badge.svg)](https://opencollective.com/nest#backer)
  [![Sponsors on Open Collective](https://opencollective.com/nest/sponsors/badge.svg)](https://opencollective.com/nest#sponsor)-->

## Description

NestJS backend for Fiscora (Spendly): REST APIs, offline-first sync for the mobile app, and the AI assistant (RAG).

- API reference: [API_DOCUMENTATION.md](API_DOCUMENTATION.md)
- Sync protocol (push/pull, entities, conflict rules): [sync_api_specs.md](sync_api_specs.md)

### Categories

The category taxonomy (parents, subcategories, icons, colours, legacy-name mapping and merchant keywords) lives in [`shared/categories.json`](shared/categories.json). After editing it, regenerate the copies used by the backend, the Flutter app and the web app (sibling folders `../spendly` and `../spendly-web`):

```bash
$ node shared/generate-categories.mjs
```

Never change or reuse an existing category id: expenses, budgets and merchant rules reference them.

### Startup data migration

`CategoriesService` runs an idempotent backfill on every boot. It gives legacy expenses, merchant rules and budgets their category ids and merges budgets that map to the same parent. Schema changes are applied by migrations (see below). Deploy the backend before a mobile build that uses category ids.

### Database migrations

`synchronize` is off. The schema changes only through migrations in `src/database/migrations`, which the app runs on boot (`migrationsRun`) before serving requests.

- The first migration, `Baseline`, is the schema as `synchronize` left it. On a database that already has the tables (production) it only records itself; on an empty database it creates everything. It cannot be reverted.
- After changing an entity, generate a migration against a database that is up to date, review the SQL, and commit it with the entity change:

```bash
npm run migration:generate -- src/database/migrations/AddSomething
npm run migration:run      # apply locally
npm run migration:revert   # undo the last one
```

The scripts read `DATABASE_URL` from `.env`, so check which database it points at before running `migration:run` or `migration:revert`.

### Dependency note

`@qdrant/js-client-rest` 1.19 removed the `search()` method used by `VectorStoreService`. Install 1.18.x (the version in `package-lock.json`) until that code moves to the new query API. `package-lock.json` is currently out of sync with `package.json`, so `npm ci` fails. Run `npm install` once and commit the updated lockfile.

## Project setup

```bash
$ npm install
```

## Compile and run the project

```bash
# development
$ npm run start

# watch mode
$ npm run start:dev

# production mode
$ npm run start:prod
```

## Run tests

```bash
# unit tests
$ npm run test

# e2e tests
$ npm run test:e2e

# test coverage
$ npm run test:cov
```

## Deployment

Pushing to `master` runs the GitHub Action, which builds and restarts the API under PM2. Pending migrations run when the API starts, so deploy the API before the web and mobile apps.

Settings read from the environment, besides `DATABASE_URL` and the Firebase credentials:

| Name | Default | What it does |
|---|---|---|
| `CORS_ORIGINS` | any origin, with a warning | Comma-separated web origins allowed to call the API. Set this in production. |
| `WEB_APP_URL` | none | Address of the web app, used for business card links in the mobile app. |
| `TRUST_PROXY` | `1` | Number of reverse proxies in front of the API, so rate limits see the real client IP. |
| `ENABLE_SWAGGER` | off in production | `true` serves the API docs in production. |

`GET /health` answers 200 when the database is reachable and 503 when it is not.

## Resources

Check out a few resources that may come in handy when working with NestJS:

- Visit the [NestJS Documentation](https://docs.nestjs.com) to learn more about the framework.
- For questions and support, please visit our [Discord channel](https://discord.gg/G7Qnnhy).
- To dive deeper and get more hands-on experience, check out our official video [courses](https://courses.nestjs.com/).
- Deploy your application to AWS with the help of [NestJS Mau](https://mau.nestjs.com) in just a few clicks.
- Visualize your application graph and interact with the NestJS application in real-time using [NestJS Devtools](https://devtools.nestjs.com).
- Need help with your project (part-time to full-time)? Check out our official [enterprise support](https://enterprise.nestjs.com).
- To stay in the loop and get updates, follow us on [X](https://x.com/nestframework) and [LinkedIn](https://linkedin.com/company/nestjs).
- Looking for a job, or have a job to offer? Check out our official [Jobs board](https://jobs.nestjs.com).

## Support

Nest is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. If you'd like to join them, please [read more here](https://docs.nestjs.com/support).

## Stay in touch

- Author - [Kamil Myśliwiec](https://twitter.com/kammysliwiec)
- Website - [https://nestjs.com](https://nestjs.com/)
- Twitter - [@nestframework](https://twitter.com/nestframework)

## License

Nest is [MIT licensed](https://github.com/nestjs/nest/blob/master/LICENSE).
