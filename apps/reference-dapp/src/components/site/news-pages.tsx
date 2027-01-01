// SPDX-License-Identifier: AGPL-3.0-only
import Link from 'next/link';
import { Fragment, type ReactNode } from 'react';
import { NEWS, newsArticle, newsDate, type NewsArticle, type NewsBlock } from './news-content';
import type { SiteLanguage } from './site-language';
import { SiteShell } from './site-shell';
import styles from './site.module.css';

/**
 * BUILD-FLOFI-PRODUCT-POLISH-006 (P11): the public News section of the site (/news and /news/<slug>), in the approved site's own type, colors
 * and spacing. Its content is `news-content.ts`: a new announcement is one more entry there, never a change to these pages.
 */
const COPY = {
  EN: { eyebrow: 'News', heading: 'News from the FloFi team', lead: 'Product announcements and engineering notes, written by the people building FloFi.',
    list: 'Announcements', read: 'Read article', by: 'By', back: 'All news', crumbs: 'Breadcrumb', sources: 'Sources', published: 'Published' },
  PT: { eyebrow: 'Notícias', heading: 'Notícias do time FloFi', lead: 'Anúncios do produto e notas de engenharia, escritos por quem constrói a FloFi.',
    list: 'Anúncios', read: 'Ler artigo', by: 'Por', back: 'Todas as notícias', crumbs: 'Trilha de navegação', sources: 'Fontes', published: 'Publicado em' },
} as const;

/** Inline `code` in a paragraph: the text between backticks. Nothing else is interpreted (no HTML, no links inside the prose). */
function inline(text: string): ReactNode {
  return text.split('`').map((part, index) => index % 2 ? <code key={index}>{part}</code> : <Fragment key={index}>{part}</Fragment>);
}
function Block({ block }: { block: NewsBlock }) {
  return block.kind === 'list' ? <ul className={styles.newsList}>{block.items.map((item, index) => <li key={index}>{inline(item)}</li>)}</ul>
    : <p>{inline(block.text)}</p>;
}

export function NewsIndexPage({ language }: { language: SiteLanguage }) {
  const t = COPY[language];
  return <SiteShell language={language} page="news">
    <main className={styles.newsPage} aria-labelledby="news-title">
      <div className={styles.docsHead}><span className={styles.mono}>{t.eyebrow}</span><h1 id="news-title">{t.heading}</h1><p>{t.lead}</p></div>
      <ul className={styles.newsGrid} aria-label={t.list}>
        {NEWS.map(entry => { const article = entry[language]; return <li key={entry.slug}>
          <article className={styles.newsCard} aria-labelledby={`news-${entry.slug}`}>
            <p className={styles.newsMeta}><span className={styles.status}>{article.category}</span><time dateTime={entry.date}>{newsDate(entry.date, language)}</time></p>
            <h2 id={`news-${entry.slug}`}>{article.title}</h2>
            <p>{article.description}</p>
            <Link href={`/news/${entry.slug}`} className={styles.pillBlue} aria-label={`${t.read}: ${article.title}`}>{t.read}</Link>
          </article>
        </li>; })}
      </ul>
    </main>
  </SiteShell>;
}

export function NewsArticlePage({ language, slug }: { language: SiteLanguage; slug: string }) {
  const t = COPY[language], entry = newsArticle(slug);
  if (!entry) return null;
  const article: NewsArticle = entry[language];
  return <SiteShell language={language} page="news" guide>
    <main className={styles.newsPage}>
      <article className={styles.article} aria-labelledby="news-article-title">
        <div className={styles.articleHead}>
          <nav aria-label={t.crumbs} className={styles.crumbs}><Link href="/news">{t.eyebrow}</Link> / {article.category}</nav>
          <h1 id="news-article-title" className={styles.newsTitle}>{article.title}</h1>
          <p>{article.description}</p>
          <p className={styles.newsByline}>{t.by} {entry.author} · {t.published} <time dateTime={entry.date}>{newsDate(entry.date, language)}</time></p>
        </div>
        {article.sections.map(section => <section key={section.id} className={styles.articleSection} aria-labelledby={`s-${section.id}`}>
          <h2 id={`s-${section.id}`}>{section.title}</h2>
          {section.blocks.map((block, index) => <Block key={index} block={block}/>)}
        </section>)}
        {entry.actions && <p className={styles.newsActions}>{entry.actions.map((action, index) => <Link key={action.href} href={action.href} className={index === 0 ? styles.pillBlue : undefined}>{action.label[language]}</Link>)}</p>}
        <section className={styles.articleSection} aria-labelledby="s-sources">
          <h2 id="s-sources">{t.sources}</h2>
          <ul className={styles.newsList}>{entry.sources.map(source => <li key={source.href}>
            <a href={source.href} target="_blank" rel="noopener noreferrer">{source.label[language]}</a></li>)}</ul>
        </section>
        <nav className={styles.pager} aria-label={t.back}><Link href="/news"><span>←</span><strong>{t.back}</strong></Link></nav>
      </article>
    </main>
  </SiteShell>;
}
