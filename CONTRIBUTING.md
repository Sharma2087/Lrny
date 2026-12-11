# Contributing to Lrny

A useful contribution starts with a specific task, the result you expected and what actually happened. Use fictional data for examples and tests. For vulnerabilities, follow [private reporting instructions](SECURITY.md#reporting-a-vulnerability).

## Sharing changes

Pull requests are welcome. The [MIT License](LICENSE) lets you keep changes private, publish a fork or contribute upstream. If you distribute a copy or a substantial portion of Lrny, keep the copyright and permission notice with it.

## Preparing a pull request

1. Start with Node.js 24 or later. Install the locked dependencies with `npm ci` and build with `npm run build`.
2. Make one focused change. Add a regression test for behavior changes. Use `npm run preview` to check the interface with sample data in both themes.
3. Run `npm run check`. Report skipped tests, platform limitations and any external services the reviewer would need. The speech integration tests require separately downloaded models.
4. Explain your change and list the files or behavior that affect user privacy. Keep draft content out of agent exports. Preserve consent checks, engine audit logging and local-only restrictions.
5. Remove real paths, meeting material, tokens, model files and test profiles from the submission. Never share screenshots of private workspaces.

See the [technical reference](docs/REFERENCE.md#development), [architecture](docs/ARCHITECTURE.md) and [security model](SECURITY.md).

## Rights in contributions

You retain copyright in your original work. By submitting a contribution for inclusion in Lrny, you license it under the project's [MIT License](LICENSE). Only submit work you have the right to share. Get any necessary employer approval and identify third-party material and its license.
