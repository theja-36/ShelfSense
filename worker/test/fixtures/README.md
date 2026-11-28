# Test data

Every mock data file says where its content comes from. `test/unit/mock-data.test.ts` fails when one does not.

| label | meaning |
| --- | --- |
| `recorded` | captured from the real service, then cleaned of secrets and personal data |
| `documented` | written from the supplier's documentation; never seen from the real service |
| `invented` | made up for a test |

Only `recorded` may be described as verified against a real service.

- JSON fixtures: a top-level `"source"` field with one of the three labels.
- Mock servers and made-up adapters (`test/mock-*/`, `test/testco/`): one `@data <label>:` line per label used, saying which parts.
