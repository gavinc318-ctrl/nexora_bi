// A small router over the History API: four pages do not need a routing library. Paths: / · /reports ·
// /reports/<id> · /metrics. Search parameters carry a report's range, data version and filters, so a page can be
// bookmarked and reloaded as it was.
import { useEffect, useState, type AnchorHTMLAttributes, type MouseEvent } from 'react'

const EVENT = 'oss911:navigate'

export function navigate(to: string, replace = false): void {
  if (replace) window.history.replaceState(null, '', to)
  else window.history.pushState(null, '', to)
  window.dispatchEvent(new Event(EVENT))
}

export function useLocation(): { path: string; search: URLSearchParams; hash: string } {
  const read = () => ({
    path: window.location.pathname,
    search: new URLSearchParams(window.location.search),
    hash: window.location.hash.slice(1),
  })
  const [loc, setLoc] = useState(read)
  useEffect(() => {
    const update = () => setLoc(read())
    window.addEventListener('popstate', update)
    window.addEventListener(EVENT, update)
    return () => {
      window.removeEventListener('popstate', update)
      window.removeEventListener(EVENT, update)
    }
  }, [])
  return loc
}

export function Link(props: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  const { to, onClick, ...rest } = props
  const click = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e)
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    navigate(to)
    window.scrollTo(0, 0)
  }
  return <a href={to} onClick={click} {...rest} />
}
