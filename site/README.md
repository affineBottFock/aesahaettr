# Landing site (`aesahaettr.com`)

Minimal static page proving the domain is under project control.

## Deployment (GitHub Pages via Actions)

`.github/workflows/pages.yml` publishes `site/` directly — no extra branch and no conflict with `docs/`.

1. Push the repository to `github.com/affineBottFock/aesahaettr` (public).
2. In repo **Settings → Pages**, set **Build and deployment → Source** to **GitHub Actions**.
3. Run the **Deploy site to GitHub Pages** workflow once (Actions tab → *Run workflow*) if the initial push ran before Pages was enabled, and confirm `https://affineBottFock.github.io/aesahaettr/` renders.
4. Still in **Settings → Pages → Custom domain**, enter `aesahaettr.com` and click **Save** (**before** adding DNS records). If GitHub asks for a domain-verification `TXT` record, add it in Njalla first.
5. Only after step 4, add the DNS records below in Njalla. Once DNS resolves and GitHub provisions the certificate, enable **Enforce HTTPS**.

## Njalla DNS records

Remove any default/placeholder `A`, `AAAA`, or `CNAME` records for `@` / `www`, do **not** add wildcard (`*`) records, then add:

| Type | Name | Value |
| --- | --- | --- |
| `A` | `@` | `185.199.108.153` |
| `A` | `@` | `185.199.109.153` |
| `A` | `@` | `185.199.110.153` |
| `A` | `@` | `185.199.111.153` |
| `AAAA` | `@` | `2606:50c0:8000::153` |
| `AAAA` | `@` | `2606:50c0:8001::153` |
| `AAAA` | `@` | `2606:50c0:8002::153` |
| `AAAA` | `@` | `2606:50c0:8003::153` |
| `CNAME` | `www` | `affineBottFock.github.io` |

Verify propagation:

```bash
dig aesahaettr.com +noall +answer -t A
dig aesahaettr.com +noall +answer -t AAAA
dig www.aesahaettr.com +noall +answer -t CNAME
```

## Local preview

```bash
# from repo root
python -m http.server 8080 --directory site
# open http://127.0.0.1:8080
```
