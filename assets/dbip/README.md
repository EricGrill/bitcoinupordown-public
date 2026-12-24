# DB-IP Country Lite

`dbip-country-lite.mmdb.gz` is the unmodified December 2026 release of
[IP to Country Lite](https://db-ip.com/db/download/ip-to-country-lite) by
[DB-IP](https://db-ip.com/), licensed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The analytics footer
carries the required credit link; keep it while this file is used.

`src/lib/visitor-country.ts` reads it to decide who is asked before Google
Analytics loads. DB-IP publishes a new release each month. To update, from the
repository root:

```sh
curl -fL -o assets/dbip/dbip-country-lite.mmdb.gz \
  "https://download.db-ip.com/free/dbip-country-lite-$(date +%Y-%m).mmdb.gz"
npm test
```

Then change the month above.
