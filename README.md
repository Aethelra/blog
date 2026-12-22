# aethelra.com blog posts

Each file in `posts/` is one article on aethelra.com. The website (a separate repository) builds every post
into the site's Uncode article layout and lists it on /news or /blog.

- **Front matter** (between the `---` lines): `title`, `date`, `type` (`news` or `blog`), `hero` (an image in
  `media/`), optional `tags`, `excerpt`, `button_label` / `button_url` / `button_title`, `image`, `align`.
- **Body**: Markdown. A heading named "Footnote" makes the list after it small print.
- **Media**: put images in `media/<year>/<month>/`. They are published exactly as uploaded (never resized or
  re-encoded), at `/wp-content/uploads/<year>/<month>/<name>`.

## Glossary

`glossary.yml` lists abbreviations and what they stand for (e.g. `MOM: Ministry of Manpower`). In every post, the
first time a term appears it gets its definition as a hover tooltip; posts never need HTML for this.

## Pages

`pages/<page>.md` sets a main page's name and summary in browser tabs and search results (it does not change
the page itself). `<page>` is the page's address, e.g. `about-us`, `employers`; the homepage is `home`.

```yaml
---
title: About Us        # " – AethelRa Consulting" is added, except on the homepage (used exactly as written)
description: One or two sentences on what the page offers.
---
```

A page without a file keeps its current title and has no description.

A push to this repository rebuilds the website.
