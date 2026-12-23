# aethelra.com blog posts

Each file in `posts/` is one article on aethelra.com. The website (a separate repository) builds every post
into the site's Uncode article layout and lists it on /news or /blog.

- **Front matter** (between the `---` lines): `title`, `date`, `type` (`news` or `blog`), `hero` (an image in
  `media/`), optional `tags`, `excerpt`, `button_label` / `button_url` / `button_title`, `image`, `show_image`, `align`.
- **Body**: Markdown. A heading named "Footnote" makes the list after it small print.
- **Media**: put images in `media/<year>/<month>/`. They are published exactly as uploaded (never resized or
  re-encoded), at `/wp-content/uploads/<year>/<month>/<name>`.

## Writing a new post in Andesine

Start it from the template: in the sidebar, **Posts → + → New from template → Post template**. It has every field, with
Category "Business", Button label "View Original Post", Align "left" and Show image ticked already set. A post made with
"New entry" shows only the required fields; any other field can be added by typing `/` on an empty line **below** the
Content box (the menu's "Optional fields"). Publishing puts the post on the site within about a minute.

## Categories, tags and scheduled posts

- **Categories and tags:** a post's Category and Tags each get their own page on the site (/category/<name>/,
  /tag/<name>/), listing their posts, and the post links to them. A new category or tag needs nothing else. To give
  one its own hero picture or a description, add an entry with exactly the same name to the Andesine **Categories**
  or **Tags** collection, pick its Hero (from the Media Library) and write its Description, then publish it. A post
  with no category is filed under "Uncategorized", as WordPress did.
- **Scheduling:** a post dated after today is published in Andesine as usual but stays off the site until its date
  (Singapore time); it appears within about half an hour after midnight that day. `scheduled-posts.json` lists the
  posts that are waiting.

## Pictures (from Google Drive)

1. Put the file in the **Media Library** folder in Google Drive (aethelraconsulting@gmail.com). Within 30 minutes (or at
   the next publish in Andesine) it is copied into `media/files/`, byte for byte, and listed in the post's **Hero** and
   **Image** drop-downs as `files/<name>` (spaces become dashes).
2. In the post, pick it as the **Hero** (banner, tiles, next-post hover) or the **Image** (the picture row under the
   article, with the lightbox). Untick **Show image** to hide the Image row without losing the choice.
3. A picture inside the article: a paragraph that is only `[image: <file name> | <description>]`, e.g.
   `[image: Team photo.jpg | Our team at the office]`. The description is the picture's alt text; a name that is not
   in the folder is left out (the build log says so) and never breaks the site.

Uploading a picture alone does not rebuild the website; the post that uses it does.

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
