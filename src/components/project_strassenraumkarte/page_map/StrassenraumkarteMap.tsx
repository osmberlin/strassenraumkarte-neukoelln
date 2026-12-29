import { useStore } from '@nanostores/react'
import 'maplibre-gl/dist/maplibre-gl.css'
import { Fragment, useEffect, useState } from 'react'
import {
  AttributionControl,
  Layer,
  Map,
  type MapEvent,
  NavigationControl,
  Source,
  type StyleSpecification,
  useMap,
  type ViewStateChangeEvent,
} from 'react-map-gl/maplibre'
import {
  clampLocation,
  type HashLocation,
  LEAFLET_ZOOM_OFFSET,
  type MapLimits,
  parseHash,
  replaceHash,
} from './hash'
import { layerMinZoom, type MapLayerConfig, resolveLayer } from './layers'
import { Overlay } from './Overlay'
import { $searchParams, type SearchParamsStrassenraumkarte } from './storeStrassenraumkarte'

// Zoom values in Leaflet zoom levels, like in the URL hash
const fallbackLocation: HashLocation = { zoom: 18, latitude: 52.47379, longitude: 13.44164 }

// Only raster tiles, so the style itself is just a background. Same colour as the tile background
// and boundary fade of the Straßenraumkarte renders (render_tiles.sh --background), so the edge is seamless
const mapStyle: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#ededed' } }],
}

const toLocation = ({ zoom, latitude, longitude }: ViewStateChangeEvent['viewState']) => ({
  zoom: zoom + LEAFLET_ZOOM_OFFSET,
  latitude,
  longitude,
})

type HashChangeListenerProps = { mapLoaded: boolean } & MapLimits

/** Follow manual edits of the `#zoom/lat/lng` hash, like leaflet-hash did */
const HashChangeListener = ({ mapLoaded, bounds, minZoom, maxZoom }: HashChangeListenerProps) => {
  const { current: map } = useMap()

  useEffect(
    function subscribeToHashChanges() {
      if (!map || !mapLoaded) return
      const handleHashChange = () => {
        const location = parseHash(window.location.hash)
        if (!location) return
        const { zoom, latitude, longitude } = clampLocation(location, { bounds, minZoom, maxZoom })
        map.jumpTo({ center: [longitude, latitude], zoom: zoom - LEAFLET_ZOOM_OFFSET })
      }
      window.addEventListener('hashchange', handleHashChange)
      return function unsubscribeFromHashChanges() {
        window.removeEventListener('hashchange', handleHashChange)
      }
    },
    [map, mapLoaded, bounds, minZoom, maxZoom],
  )

  return null
}

// Wheel distance (px) for one zoom level: one mouse wheel notch is ~50–120px, a trackpad swipe adds up
const WHEEL_PX_PER_ZOOM_LEVEL = 50
// A pause longer than this starts a new wheel gesture
const WHEEL_GESTURE_RESET_MS = 200
const ZOOM_ANIMATION_MS = 200

const wheelDeltaInPixels = (event: WheelEvent) => {
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) return event.deltaY * 40
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) return event.deltaY * 800
  return event.deltaY
}

/**
 * Raster tiles are only sharp at integer zoom levels, so the map always rests on one
 * (like Leaflet's `zoomSnap: 1`): the mouse wheel steps one level at a time, and every other
 * fractional zoom (pinch, box zoom, double clicks during an animation) snaps to the nearest level.
 */
const IntegerZoom = ({ mapLoaded }: { mapLoaded: boolean }) => {
  const { current: mapRef } = useMap()

  useEffect(
    function snapZoomToIntegers() {
      if (!mapRef || !mapLoaded) return
      const map = mapRef.getMap()
      const container = map.getCanvasContainer()

      let wheelPixels = 0
      let lastWheelTime = 0
      let wheelTargetZoom: number | undefined

      const handleWheel = (event: WheelEvent) => {
        event.preventDefault()
        if (event.timeStamp - lastWheelTime > WHEEL_GESTURE_RESET_MS) wheelPixels = 0
        lastWheelTime = event.timeStamp
        wheelPixels += wheelDeltaInPixels(event)
        if (Math.abs(wheelPixels) < WHEEL_PX_PER_ZOOM_LEVEL) return

        const direction = wheelPixels < 0 ? 1 : -1
        wheelPixels = 0
        // Continue from the level we are already zooming to, so fast scrolling adds up
        const fromZoom =
          map.isZooming() && wheelTargetZoom !== undefined
            ? wheelTargetZoom
            : Math.round(map.getZoom())
        const zoom = Math.min(Math.max(fromZoom + direction, map.getMinZoom()), map.getMaxZoom())
        if (zoom === Math.round(map.getZoom()) && !map.isZooming()) return
        wheelTargetZoom = zoom
        const rect = container.getBoundingClientRect()
        map.easeTo({
          zoom,
          around: map.unproject([event.clientX - rect.left, event.clientY - rect.top]),
          duration: ZOOM_ANIMATION_MS,
        })
      }

      let lastSnapTarget: number | undefined

      const handleMoveEnd = () => {
        // `moveend` also fires when an animation is interrupted by the next one; wait for the last
        setTimeout(() => {
          if (map.isMoving()) return
          const zoom = map.getZoom()
          if (Math.abs(zoom - Math.round(zoom)) < 1e-6) {
            lastSnapTarget = undefined
            return
          }
          // `maxBounds` can stop zooming out (screen wider than the release area), so if the last
          // snap did not reach its level, zoom in to the next level instead of trying again
          const roundedZoom = Math.round(zoom)
          const snappedZoom = Math.min(
            lastSnapTarget === roundedZoom ? Math.ceil(zoom) : roundedZoom,
            Math.floor(map.getMaxZoom()),
          )
          lastSnapTarget = snappedZoom
          map.easeTo({ zoom: snappedZoom, duration: ZOOM_ANIMATION_MS })
        }, 0)
      }

      container.addEventListener('wheel', handleWheel, { passive: false })
      map.on('moveend', handleMoveEnd)
      return function removeIntegerZoom() {
        container.removeEventListener('wheel', handleWheel)
        map.off('moveend', handleMoveEnd)
      }
    },
    [mapRef, mapLoaded],
  )

  return null
}

type Props = { layers: MapLayerConfig[] } & Omit<MapLimits, 'bounds'>

export const StrassenraumkarteMap = ({ layers, minZoom, maxZoom }: Props) => {
  const params = useStore($searchParams) as SearchParamsStrassenraumkarte
  const selectedLayer = resolveLayer(layers, params.map)
  // Each layer has its own area (e.g. Release 02 all of Berlin, Release 01 Neukölln); the map stays inside
  const limits = {
    bounds: selectedLayer.bounds,
    minZoom: layerMinZoom(selectedLayer, minZoom),
    maxZoom,
  }
  const [mapLoaded, setMapLoaded] = useState(false)
  const [location, setLocation] = useState(() =>
    clampLocation(parseHash(window.location.hash) ?? fallbackLocation, limits),
  )

  // Make the current state shareable right away, like the old page did.
  // Not in `onLoad` which only fires after the first render frame (never in background tabs).
  // Old values (no `?map`, `micromap`, `micromap_preview`, unknown) are redirected to the release id
  // they resolve to, e.g. `?map=release02` for the latest Straßenraumkarte.
  useEffect(function writeInitialUrlState() {
    replaceHash(location)
    const currentParams = $searchParams.get()
    $searchParams.open({ ...currentParams, map: resolveLayer(layers, currentParams.map).id }, true)
  }, [])

  const handleLoad = (event: MapEvent) => {
    // The hash has no bearing, so rotation would be lost on reload (and there is no compass to reset it)
    event.target.touchZoomRotate.disableRotation()
    event.target.keyboard.disableRotation()
    setMapLoaded(true)
  }

  const handleMoveEnd = (event: ViewStateChangeEvent) => {
    const newLocation = toLocation(event.viewState)
    setLocation(newLocation)
    replaceHash(newLocation)
  }

  const handleSelectLayer = (layerId: string) => {
    $searchParams.open({ ...params, map: layerId })
  }

  return (
    <Map
      initialViewState={{
        longitude: location.longitude,
        latitude: location.latitude,
        zoom: location.zoom - LEAFLET_ZOOM_OFFSET,
      }}
      minZoom={limits.minZoom - LEAFLET_ZOOM_OFFSET}
      maxZoom={maxZoom - LEAFLET_ZOOM_OFFSET}
      maxBounds={selectedLayer.maxBounds ?? selectedLayer.bounds}
      mapStyle={mapStyle}
      style={{ width: '100%', height: '100%' }}
      // Replaced by our own wheel handling that steps whole zoom levels, see `IntegerZoom`
      scrollZoom={false}
      dragRotate={false}
      pitchWithRotate={false}
      touchPitch={false}
      attributionControl={false}
      locale={{
        'NavigationControl.ZoomIn': 'Hineinzoomen',
        'NavigationControl.ZoomOut': 'Herauszoomen',
      }}
      onLoad={handleLoad}
      onMoveEnd={handleMoveEnd}
    >
      {/* All layers stay mounted so switching (e.g. comparing releases) keeps their tiles warm.
          MapLibre only requests tiles (and shows attribution) for visible layers. */}
      {layers.map((layer) => (
        <Fragment key={layer.id}>
          <Source
            id={layer.id}
            type="raster"
            tiles={[layer.tiles]}
            tileSize={256}
            minzoom={layer.minNativeZoom}
            maxzoom={layer.maxNativeZoom}
            attribution={layer.attribution}
            bounds={layer.bounds}
          />
          <Layer
            id={`${layer.id}-layer`}
            type="raster"
            source={layer.id}
            layout={{ visibility: layer.id === selectedLayer.id ? 'visible' : 'none' }}
          />
        </Fragment>
      ))}

      <NavigationControl showCompass={false} position="top-right" />
      <AttributionControl compact={false} position="bottom-right" />
      <HashChangeListener mapLoaded={mapLoaded} {...limits} />
      <IntegerZoom mapLoaded={mapLoaded} />

      <Overlay
        layers={layers}
        selectedLayer={selectedLayer}
        onSelectLayer={handleSelectLayer}
        location={location}
        minZoom={minZoom}
      />
    </Map>
  )
}
