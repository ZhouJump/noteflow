import { computed, toValue, type MaybeRefOrGetter } from 'vue'

const PRODUCT_NAME = 'NoteFlow'
const PRODUCT_TAGLINE = '乐谱识别与演奏辅助'
const PRODUCT_INTRO = 'NoteFlow 是一款在本机运行的乐谱识别与演奏辅助应用。'

/**
 * Page-level SEO composition: title, description and social share cards.
 *
 * Every page supplies its own name/purpose (which may be a reactive getter for
 * IndexedDB-loaded score or collection data). Titles always append the product
 * identity, and descriptions always start with the same concise product intro
 * followed by the page purpose, without usage instructions.
 */
export function usePageSeo(
  page: MaybeRefOrGetter<string>,
  purpose: MaybeRefOrGetter<string>
): void {
  const title = computed(() => {
    const name = toValue(page).trim()
    return name.length === 0
      ? `${PRODUCT_NAME} · ${PRODUCT_TAGLINE}`
      : `${name} · ${PRODUCT_NAME} · ${PRODUCT_TAGLINE}`
  })
  const description = computed(() => {
    const text = toValue(purpose).trim()
    return text.length === 0 ? PRODUCT_INTRO : `${PRODUCT_INTRO}${text}`
  })
  useSeoMeta({
    title,
    description,
    ogTitle: title,
    ogDescription: description,
    twitterTitle: title,
    twitterDescription: description
  })
}
