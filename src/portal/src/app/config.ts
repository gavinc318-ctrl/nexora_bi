// The runtime settings, from the portal's static file program (/config.json, oss911_svc.portal): one build serves
// every environment.
export interface PortalConfig {
  oidc: { authority: string; client_id: string; redirect_path: string }
  api_base: string
}

export async function loadConfig(): Promise<PortalConfig> {
  const res = await fetch('/config.json', { cache: 'no-store' })
  if (!res.ok) throw new Error(`/config.json: HTTP ${res.status}`)
  return (await res.json()) as PortalConfig
}
