/** A 3D model on the page: it turns slowly until the person takes it, and nothing is drawn while nobody sees it move. */

// By name, so that the page carries only these parts of the library. Whoever shows a model brings this file then.
import {
  Box3, CanvasTexture, DirectionalLight, Mesh, MeshBasicMaterial, NoToneMapping, PerspectiveCamera, PlaneGeometry, PMREMGenerator, Scene, Spherical, Vector3,
  WebGLRenderer, type MeshStandardMaterial, type Object3D, type Texture,
} from "three"
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js"
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js"
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js"

export interface Stage {
  /** Its real size, in centimetres: width, height and depth. */
  size: [number, number, number]
  /** With the keys: to the sides and up, in radians. */
  turn: (sideways: number, up: number) => void
  /** Nothing is drawn meanwhile. */
  rest: (resting: boolean) => void
  /** How it is seen now, to show it without the stage. */
  picture: () => string
  /** The same model as the iPhone reads it, to be put in a room. */
  forIphone: () => Promise<ArrayBuffer>
  close: () => void
}

const FIELD = 30 // degrees
const FROM_THE_SIDE = 24
const FROM_ABOVE = 14
const MARGIN = 1.04
const ONE_TURN_S = 26
/** Drawn slower than this, one after another, turning by itself holds up the whole page: it waits for the person then. */
const SLOW_MS = 125
const SLOW_IN_A_ROW = 3

const meshesOf = (root: Object3D): Mesh[] => {
  const found: Mesh[] = []
  root.traverse((node) => { if ((node as Mesh).isMesh) found.push(node as Mesh) })
  return found
}
const materialsOf = (mesh: Mesh) => (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as MeshStandardMaterial[]

/**
 * @param options `still`: it waits for the person instead of turning by itself. `large`: it fills the screen, so that the
 *   wheel and two fingers bring it closer; inside the chat the page scrolls over it. `onTaken`: the person turns it.
 */
export async function openStage(host: HTMLElement, file: ArrayBuffer, { still = false, large = false, onTaken }: { still?: boolean; large?: boolean; onTaken?: () => void } = {}): Promise<Stage> {
  const { scene: model } = await new GLTFLoader().parseAsync(file, "")
  // A canvas gives back what it holds only once: each stage has its own.
  const canvas = document.createElement("canvas")
  canvas.className = "absolute inset-0 h-full w-full"
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "low-power" })
  // Its colours are seen as they are: no filter over them, a soft room around it and one light from who looks.
  renderer.toneMapping = NoToneMapping
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
  const scene = new Scene()
  const room = new PMREMGenerator(renderer)
  const around = room.fromScene(new RoomEnvironment(renderer), 0.04)
  scene.environment = around.texture
  room.dispose()

  const box = new Box3().setFromObject(model)
  const [size, centre] = [box.getSize(new Vector3()), box.getCenter(new Vector3())]
  model.position.sub(centre)
  scene.add(model)
  const meshes = meshesOf(model)
  for (const mesh of meshes) for (const material of materialsOf(mesh)) material.envMapIntensity = 0.62
  const radius = size.length() / 2 || 1

  // What it stands on: a shadow that fades.
  const ink = document.createElement("canvas")
  ink.width = ink.height = 128
  const pen = ink.getContext("2d")
  if (pen) {
    const fade = pen.createRadialGradient(64, 64, 0, 64, 64, 64)
    for (const [at, alpha] of [[0, 0.34], [0.45, 0.16], [1, 0]]) fade.addColorStop(at, `rgba(0,0,0,${alpha})`)
    pen.fillStyle = fade
    pen.fillRect(0, 0, 128, 128)
  }
  const shadow = new Mesh(
    new PlaneGeometry(1, 1),
    new MeshBasicMaterial({ map: new CanvasTexture(ink), transparent: true, depthWrite: false }),
  )
  shadow.rotation.x = -Math.PI / 2
  shadow.position.y = -size.y / 2 - radius * 0.03
  shadow.scale.set(size.x * 1.25 + radius * 0.25, size.z * 1.25 + radius * 0.35, 1)
  scene.add(shadow)

  const camera = new PerspectiveCamera(FIELD, 1, radius / 100, radius * 40)
  const light = new DirectionalLight(0xffffff, 1)
  light.position.set(1, 1.4, 1.6)
  camera.add(light)
  scene.add(camera)
  const controls = new OrbitControls(camera, canvas)
  controls.enablePan = false
  controls.enableZoom = large
  controls.enableDamping = true
  controls.autoRotate = !still
  controls.autoRotateSpeed = 60 / ONE_TURN_S
  controls.maxPolarAngle = Math.PI * 0.92
  // A finger that goes up or down moves the page; one that goes to the side turns the model.
  if (!large) canvas.style.touchAction = "pan-y"

  let [frame, resting, closed, own] = [0, false, false, false]
  let [last, slow] = [0, 0]
  const draw = (now: number) => {
    frame = 0
    if (closed) return
    if (controls.autoRotate) {
      slow = last && now - last > SLOW_MS ? slow + 1 : 0
      last = now
      if (slow >= SLOW_IN_A_ROW) controls.autoRotate = false
    }
    const moved = controls.update()
    renderer.render(scene, camera)
    if (moved || controls.autoRotate) wake()
  }
  const wake = () => { if (!frame && !resting && !closed) frame = requestAnimationFrame(draw) }
  const place = () => {
    const [width, height] = [host.clientWidth || 1, host.clientHeight || 1]
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    const half = (FIELD * Math.PI) / 360
    const far = (radius * MARGIN) / Math.sin(Math.min(half, Math.atan(Math.tan(half) * camera.aspect)))
    controls.minDistance = far * 0.35
    controls.maxDistance = far * 1.6
    if (!own) {
      const [side, up] = camera.position.lengthSq() ? [controls.getAzimuthalAngle(), Math.PI / 2 - controls.getPolarAngle()] : [(FROM_THE_SIDE * Math.PI) / 180, (FROM_ABOVE * Math.PI) / 180]
      camera.position.setFromSphericalCoords(far, Math.PI / 2 - up, side)
    }
    renderer.render(scene, camera)
    wake()
  }
  const taken = () => { own = true; controls.autoRotate = false; onTaken?.(); wake() }
  controls.addEventListener("start", taken)
  controls.addEventListener("change", wake)
  const seen = new ResizeObserver(place)
  host.append(canvas)
  place()
  seen.observe(host)

  return {
    size: [size.x * 100, size.y * 100, size.z * 100],
    turn(sideways, up) {
      taken()
      const at = new Spherical().setFromVector3(camera.position)
      at.theta += sideways
      at.phi = Math.min(controls.maxPolarAngle, Math.max(0.05, at.phi - up))
      camera.position.setFromSpherical(at)
    },
    rest(value) {
      resting = value
      last = 0 // what it rested is not a slow frame
      wake()
    },
    picture() {
      renderer.render(scene, camera)
      return canvas.toDataURL("image/png")
    },
    async forIphone() {
      const { USDZExporter } = await import("three/examples/jsm/exporters/USDZExporter.js")
      // On its floor, and without the shadow.
      const alone = new Scene()
      const copy = model.clone()
      copy.position.y += size.y / 2
      alone.add(copy)
      alone.updateMatrixWorld(true)
      const made = await new USDZExporter().parse(alone)
      return made.buffer.slice(made.byteOffset, made.byteOffset + made.byteLength) as ArrayBuffer
    },
    close() {
      if (closed) return
      closed = true
      cancelAnimationFrame(frame)
      seen.disconnect()
      controls.dispose()
      for (const mesh of [...meshes, shadow]) {
        mesh.geometry.dispose()
        for (const material of materialsOf(mesh as Mesh)) {
          for (const value of Object.values(material)) if ((value as Texture)?.isTexture) (value as Texture).dispose()
          material.dispose()
        }
      }
      around.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    },
  }
}
