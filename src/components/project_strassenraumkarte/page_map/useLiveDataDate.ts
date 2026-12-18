import { useEffect, useState } from 'react'
import type { MapLayerConfig } from './layers'

const isoDate = /^\d{4}-\d{2}-\d{2}/

// One request per file and page load, shared by all components that ask
const requests = new Map<string, Promise<string | undefined>>()

const loadDataDate = (url: string) => {
  let request = requests.get(url)
  if (!request) {
    request = fetch(url, { cache: 'no-cache' })
      .then((response) => (response.ok ? response.json() : undefined))
      .then((meta: { dataDate?: unknown } | undefined) =>
        typeof meta?.dataDate === 'string' && isoDate.test(meta.dataDate)
          ? meta.dataDate.slice(0, 10)
          : undefined,
      )
      .catch(() => undefined)
    requests.set(url, request)
  }
  return request
}

/**
 * Data date of a layer: the date from its `dataDateUrl` (uploaded with every tile update, so it
 * changes without a new build of this page), else the `dataDate` of the release file.
 */
export const useLiveDataDate = (layer: MapLayerConfig) => {
  const [liveDate, setLiveDate] = useState<string | undefined>(undefined)

  useEffect(() => {
    if (!layer.dataDateUrl) return
    let active = true
    loadDataDate(layer.dataDateUrl).then((date) => {
      if (active) setLiveDate(date)
    })
    return () => {
      active = false
    }
  }, [layer.dataDateUrl])

  return liveDate ?? layer.dataDate
}
