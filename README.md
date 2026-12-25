# aethelra.com blog posts

Each file in `posts/` is one article on aethelra.com. The website (a separate repository) builds every post
into the site's Uncode article layout and lists it on /news or /blog.

- **Front matter** (between the `---` lines): `title`, `date`, `type` (`news` or `blog`), `hero` (an image in
  `media/`), optional `tags`, `excerpt`, `button_label` / `button_url` / `button_title`, `image`, `show_image`, `align`.
- **Body**: Markdown. A heading named "Footnote" makes the list after it small print.
- **Media**: put images in `media/<year>/<month>/`. They are published exactly as uploaded (never resized or
  re-encoded), at `/wp-content/uploads/<year>/<month>/<name>`.

## Writing a new post in Andesine

Start it inside its folder: in the sidebar, **Posts → Blog** (or **News**) **→ + → New from template → Post template**. The folder decides whether it is a Blog or a News post; a post outside both folders is not published on the site. It has every field, with
Category "Business", Button label "View Original Post", Align "left" and Show image ticked already set. A post made with
"New entry" shows only the required fields; any other field can be added by typing `/` on an empty line **below** the
Content box (the menu's "Optional fields"). Publishing puts the post on the site within about a minute.

## Categories, tags and scheduled posts

Every category and tag a published post uses has its own page on the site (/category/<name>/, /tag/<name>/),
listing its posts, and the post links to it. A post with no category is filed under "Uncategorized", as WordPress did.

**A new category or tag.** Category and Tags are drop-downs in the Posts schema, so a new name is added there once:
Posts (⋮) → edit the schema → click the **Category** (or **Tags**) field → type the name in **Add option**, Enter →
**Save & apply** (the content-loss warning is safe here: adding an option removes nothing). Then pick it on a post and
publish; its page appears within about a minute, with the default hero.

**Its own hero and description (optional).**
1. Drop the picture into the Drive **Media Library** folder; within seconds it is listed in every Hero drop-down.
2. In the Andesine **Categories** (or **Tags**) collection: **+ → New entry**, named exactly like the drop-down option
   (capitals and punctuation do not matter).
3. On the empty line below the name type `/`, add **Hero** and **Description**, fill them in, and publish.

To change it, edit that entry and publish again. To go back to the default hero, **clear its Hero field and publish;
do not delete the entry.** The sync never deletes anything when Andesine answers with an empty list (so a glitch can
never wipe the blog), which means deleting the last entry of a collection would leave its hero on the site.

**Scheduling.** A post dated after today is published in Andesine as usual but stays off the site until its date
(Singapore time); it appears within about half an hour after midnight that day. `scheduled-posts.json` lists the
posts that are waiting.

## Pictures inside a post

Put a picture anywhere in the text with Andesine's **Image** block: type `/image` on an empty line, then upload it or
pick it with **Choose existing**. You see it in place while you write, and the site shows it there with Uncode's lightbox.

- If the same picture is in the Drive **Media Library**, the site shows the Drive original (byte for byte), not
  Andesine's copy. Otherwise it shows Andesine's copy, which looks the same but is re-encoded.
- **GIFs:** Andesine refuses animated pictures (GIF, APNG and animated WebP alike). Put the GIF in the Media Library,
  then open **https://aethelra.com/stills/gif/**, download that GIF's still and insert it with `/image`. The still shows
  in the editor with a black label naming its GIF; the site shows the animated GIF in its place. The label also holds a
  code the site reads, so use the still as downloaded (do not crop it). The page is not linked or indexed anywhere.
- Nothing is left behind: a copy the site stored from Andesine is deleted as soon as no post uses it.
- The older line form still works: a paragraph that is only `[image: <Drive file name> | <alt text>]`.

## Discussion on LinkedIn

Posts have no comments (the WordPress comment form drew only spam). After sharing a post on LinkedIn, copy that
LinkedIn post's address into the post's **LinkedIn post** field (type `/` below the article, Optional fields) and publish:
the post then shows a **Discuss on LinkedIn** button beside the share icons. Without it, only the share icons show.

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
