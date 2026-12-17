import { useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { Html, Line } from '@react-three/drei'
import * as THREE from 'three'
import Galaxy from './Galaxy'
import Glow from './Glow'
import Earth from './Earth.jsx'
import { ACCENT } from '../config'
import { drawSky, makeStars } from './lensPanel'
import { CYCLE, lensState, ubAt, alphaAt, magnification, brightness } from './lensPhysics'

/* ============================================================
   Susunan adegan (satuan bebas, relatif terhadap LENS_CENTER)
   Ubah angka-angka di sini kalau mau menggeser posisi.
   ============================================================ */
const E = new THREE.Vector3(-17, 0, 8)      // Bumi
const B = new THREE.Vector3(17, 0, -12)     // galaksi latar (sumber cahaya)
const R_E = 2.6                             // radius Einstein (skala adegan)
const SHEET_Y = -7                          // tinggi jaring ruang-waktu
const DIP = 5                               // kedalaman lekukan di bawah lensa
const RS = 3.2                              // lebar lekukan
const PANEL_POS = new THREE.Vector3(21, 8, -10)
const PANEL_ROT = [-0.06, -0.3, 0.02]
const PW = 12.5                             // lebar panel
const PH = 7.8                              // tinggi panel
const FAN = 18                              // jumlah sinar tambahan di sekitar lensa

// arah-arah turunan (jangan diubah)
const D = B.clone().sub(E).normalize()      // arah Bumi → galaksi latar
const Q = new THREE.Vector3(-D.z, 0, D.x)   // "kanan" menurut Bumi, tegak lurus garis pandang
const UP = new THREE.Vector3(0, 1, 0)
const P0 = E.clone().lerp(B, 0.5)           // titik lensa tepat sejajar
const W = new THREE.Vector3(1, 0, 0)        // arah lensa bergerak

// vektor kerja (dipakai ulang tiap frame supaya tidak membebani memori)
const L = new THREE.Vector3()
const M = new THREE.Vector3()
const T = new THREE.Vector3()
const K = new THREE.Vector3()
const C = new THREE.Vector3()
const K1 = new THREE.Vector3()
const K2 = new THREE.Vector3()

const setSeg = (arr, o, a, b) => {
  arr[o] = a.x; arr[o + 1] = a.y; arr[o + 2] = a.z
  arr[o + 3] = b.x; arr[o + 4] = b.y; arr[o + 5] = b.z
}
const emptyGeo = (n) => {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3))
  return g
}

/* ============================================================
   Adegan utama
   ============================================================ */
export default function Lensing({ active }) {
  // tekstur cahaya lembut untuk sprite yang bisa memudar
  const glowTex = useMemo(() => {
    const c = document.createElement('canvas')
    c.width = c.height = 128
    const g = c.getContext('2d')
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64)
    gr.addColorStop(0, 'rgba(255,255,255,1)')
    gr.addColorStop(0.25, 'rgba(255,255,255,0.35)')
    gr.addColorStop(1, 'rgba(255,255,255,0)')
    g.fillStyle = gr
    g.fillRect(0, 0, 128, 128)
    return new THREE.CanvasTexture(c)
  }, [])

  // jaring ruang-waktu: garis-garis kotak yang bisa melengkung
  const sheet = useMemo(() => {
    const nx = 44, nz = 30, x0 = -44, x1 = 44, z0 = -40, z1 = 20
    const count = (nx + 1) * (nz + 1)
    const base = new Float32Array(count * 2)
    const pos = new Float32Array(count * 3)
    const idx = []
    const id = (i, j) => j * (nx + 1) + i
    for (let j = 0; j <= nz; j++) {
      for (let i = 0; i <= nx; i++) {
        const x = x0 + ((x1 - x0) * i) / nx
        const z = z0 + ((z1 - z0) * j) / nz
        const k = id(i, j)
        base[k * 2] = x; base[k * 2 + 1] = z
        pos[k * 3] = x; pos[k * 3 + 1] = SHEET_Y; pos[k * 3 + 2] = z
      }
    }
    for (let j = 0; j <= nz; j++) for (let i = 0; i < nx; i++) idx.push(id(i, j), id(i + 1, j))
    for (let i = 0; i <= nx; i++) for (let j = 0; j < nz; j++) idx.push(id(i, j), id(i, j + 1))
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setIndex(idx)
    return { geo, base }
  }, [])

  // sinar cahaya (diperbarui tiap frame)
  const rays = useMemo(() => ({ r1: emptyGeo(4), r2: emptyGeo(4), fan: emptyGeo(FAN * 4) }), [])

  // garis tegak dari lensa ke jaring
  const dropGeo = useMemo(
    () => new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, SHEET_Y - DIP, 0)]),
    []
  )

  // panel "what earth sees"
  const panel = useMemo(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 400
    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.minFilter = THREE.LinearFilter
    tex.generateMipmaps = false
    return { canvas, ctx: canvas.getContext('2d'), tex, stars: makeStars() }
  }, [])

  // sudut-sudut panel (untuk garis putus-putus dari galaksi latar)
  const corners = useMemo(() => {
    const e = new THREE.Euler(...PANEL_ROT)
    const c = (x, y) => new THREE.Vector3(x, y, 0).applyEuler(e).add(PANEL_POS).toArray()
    return { bl: c(-PW / 2, -PH / 2), tl: c(-PW / 2, PH / 2) }
  }, [])

  const lensRef = useRef()
  const lensCore = useRef()
  const lensGlowA = useRef()
  const lensGlowB = useRef()
  const lensLabel = useRef()
  const dropMat = useRef()
  const bgGlow = useRef()
  const mat1 = useRef()
  const mat2 = useRef()
  const matFan = useRef()
  const wasActive = useRef(false)
  const t0 = useRef(0)
  const frame = useRef(0)

  useFrame(({ clock }) => {
    const t = clock.elapsedTime

    // siklus dimulai dari awal setiap kali halaman about dibuka
    if (active && !wasActive.current) t0.current = t
    wasActive.current = active
    if (!active) return

    const p = (((t - t0.current) / CYCLE) % 1 + 1) % 1
    const ub = ubAt(p)               // posisi lensa relatif terhadap sumber (satuan radius Einstein)
    const alpha = alphaAt(p)         // lensa memudar masuk / keluar
    lensState.p = p
    lensState.ub = ub
    lensState.alpha = alpha

    // --- posisi lensa di sepanjang jalurnya ---
    const s = (ub * R_E) / Q.x
    L.set(P0.x + s * W.x, 0, P0.z + s * W.z)
    lensRef.current.position.copy(L)
    T.copy(L).sub(P0)
    M.copy(P0).addScaledVector(D, T.dot(D))     // titik di garis pandang yang sebidang dengan lensa

    // --- posisi dua bayangan (persamaan lensa titik) ---
    const bh = -ub
    const r2 = Math.sqrt(bh * bh + 4)
    const th1 = (bh + r2) / 2
    const th2 = (bh - r2) / 2
    K1.copy(M).addScaledVector(Q, (ub + th1) * R_E)
    K2.copy(M).addScaledVector(Q, (ub + th2) * R_E)

    const a1 = rays.r1.attributes.position
    setSeg(a1.array, 0, B, K1); setSeg(a1.array, 6, K1, E); a1.needsUpdate = true
    const a2 = rays.r2.attributes.position
    setSeg(a2.array, 0, B, K2); setSeg(a2.array, 6, K2, E); a2.needsUpdate = true

    // kecerahan tiap bayangan: mu± = (A ± 1) / 2
    const A = magnification(Math.max(Math.abs(ub), 0.05))
    // bayangan terang selalu di sisi sumber: th1 kalau bh >= 0, th2 kalau bh < 0
    const dim = Math.min(0.9, 0.5 * (A - 1) * 1.1)
    mat1.current.opacity = bh >= 0 ? 0.9 : dim
    mat2.current.opacity = bh >= 0 ? dim : 0.9

    // --- kipas sinar di sekeliling lensa (tampak saat hampir sejajar) ---
    C.copy(M).addScaledVector(Q, ub * R_E * 0.5)
    const rf = 0.5 * r2 * R_E
    const af = rays.fan.attributes.position
    for (let k = 0; k < FAN; k++) {
      const ph = (k / FAN) * Math.PI * 2
      K.copy(C).addScaledVector(Q, Math.cos(ph) * rf).addScaledVector(UP, Math.sin(ph) * rf)
      setSeg(af.array, k * 12, B, K)
      setSeg(af.array, k * 12 + 6, K, E)
    }
    af.needsUpdate = true
    matFan.current.opacity = 0.5 * Math.exp(-((Math.abs(ub) / 1.3) ** 2)) * alpha

    // --- jaring melengkung di bawah lensa ---
    const sp = sheet.geo.attributes.position
    const arr = sp.array
    const base = sheet.base
    for (let i = 0; i < sp.count; i++) {
      const dx = base[i * 2] - L.x
      const dz = base[i * 2 + 1] - L.z
      arr[i * 3 + 1] = SHEET_Y - (DIP * alpha) / Math.sqrt(1 + (dx * dx + dz * dz) / (RS * RS))
    }
    sp.needsUpdate = true

    // --- lensa memudar ---
    lensCore.current.material.opacity = alpha
    lensGlowA.current.material.opacity = 0.9 * alpha
    lensGlowB.current.material.opacity = alpha
    dropMat.current.opacity = 0.4 * alpha
    if (lensLabel.current) lensLabel.current.style.opacity = alpha

    // --- galaksi latar makin terang saat dibesarkan lensa ---
    const br = brightness(ub)
    bgGlow.current.material.opacity = Math.min(1, 0.3 + 0.1 * br)
    bgGlow.current.scale.setScalar(5 + 0.6 * br)

    // --- panel what earth sees (digambar ulang tiap 2 frame) ---
    if (frame.current++ % 2 === 0) {
      drawSky(panel.ctx, 640, 400, ub, alpha, panel.stars)
      panel.tex.needsUpdate = true
    }
  })

  const lineProps = { color: '#9aa4d0', lineWidth: 1, transparent: true, opacity: 0.32 }

  return (
    <group>
      {/* jaring ruang-waktu */}
      <lineSegments geometry={sheet.geo} frustumCulled={false}>
        <lineBasicMaterial color="#9aa4d0" transparent opacity={0.26} depthWrite={false} />
      </lineSegments>

      {/* garis tegak dari Bumi dan galaksi latar ke jaring */}
      <Line points={[[E.x, 0, E.z], [E.x, SHEET_Y, E.z]]} {...lineProps} />
      <Line points={[[B.x, 0, B.z], [B.x, SHEET_Y, B.z]]} {...lineProps} />

      {/* sinar cahaya */}
      <lineSegments geometry={rays.r1} frustumCulled={false}>
        <lineBasicMaterial ref={mat1} color={ACCENT} transparent opacity={0.9} depthWrite={false} blending={THREE.AdditiveBlending} />
      </lineSegments>
      <lineSegments geometry={rays.r2} frustumCulled={false}>
        <lineBasicMaterial ref={mat2} color={ACCENT} transparent opacity={0} depthWrite={false} blending={THREE.AdditiveBlending} />
      </lineSegments>
      <lineSegments geometry={rays.fan} frustumCulled={false}>
        <lineBasicMaterial ref={matFan} color={ACCENT} transparent opacity={0} depthWrite={false} blending={THREE.AdditiveBlending} />
      </lineSegments>

      {/* Bumi */}
      <Earth position={E.toArray()} />

      {/* galaksi latar */}
      <group position={B.toArray()}>
        <Galaxy
          rotation={[1.05, 0.3, 0.2]}
          radius={2.3}
          count={3200}
          branches={2}
          spin={1.3}
          size={0.07}
          speed={0.05}
          inside="#ffffff"
          outside="#7f9bff"
        />
        <sprite ref={bgGlow} scale={[5, 5, 1]}>
          <spriteMaterial map={glowTex} color="#bcd0ff" transparent depthWrite={false} blending={THREE.AdditiveBlending} opacity={0.3} />
        </sprite>
      </group>

      {/* galaksi pelensa (bergerak, memudar masuk dan keluar) */}
      <group ref={lensRef}>
        <mesh ref={lensCore}>
          <sphereGeometry args={[0.38, 24, 24]} />
          <meshBasicMaterial color="#ffe9c4" transparent opacity={0} />
        </mesh>
        <sprite ref={lensGlowA} scale={[9, 9, 1]}>
          <spriteMaterial map={glowTex} color="#ffb347" transparent depthWrite={false} blending={THREE.AdditiveBlending} opacity={0} />
        </sprite>
        <sprite ref={lensGlowB} scale={[3.4, 3.4, 1]}>
          <spriteMaterial map={glowTex} color="#fff1c9" transparent depthWrite={false} blending={THREE.AdditiveBlending} opacity={0} />
        </sprite>
        <lineSegments geometry={dropGeo} frustumCulled={false}>
          <lineBasicMaterial ref={dropMat} color="#9aa4d0" transparent opacity={0} depthWrite={false} />
        </lineSegments>
        {active && (
          <Html position={[0, SHEET_Y - DIP - 0.9, 0]} center style={{ pointerEvents: 'none' }}>
            <div ref={lensLabel} className="lens-label" style={{ opacity: 0 }}>foreground galaxy</div>
          </Html>
        )}
      </group>

      {/* panel "what earth sees" */}
      <group position={PANEL_POS.toArray()} rotation={PANEL_ROT}>
        <mesh>
          <planeGeometry args={[PW, PH]} />
          <meshBasicMaterial map={panel.tex} toneMapped={false} side={THREE.DoubleSide} />
        </mesh>
        <Line
          points={[[-PW / 2, -PH / 2, 0], [PW / 2, -PH / 2, 0], [PW / 2, PH / 2, 0], [-PW / 2, PH / 2, 0], [-PW / 2, -PH / 2, 0]]}
          color="#b9b6ae"
          lineWidth={1}
          transparent
          opacity={0.55}
        />
      </group>
      <Line points={[B.toArray(), corners.bl]} color="#c9c5bb" lineWidth={1} dashed dashSize={0.5} gapSize={0.45} transparent opacity={0.4} />
      <Line points={[B.toArray(), corners.tl]} color="#c9c5bb" lineWidth={1} dashed dashSize={0.5} gapSize={0.45} transparent opacity={0.4} />

      {/* label */}
      {active && (
        <>
          <Html position={[E.x, SHEET_Y - 0.5, E.z]} center style={{ pointerEvents: 'none' }}>
            <div className="lens-label">earth</div>
          </Html>
          <Html position={[B.x, SHEET_Y - 0.5, B.z]} center style={{ pointerEvents: 'none' }}>
            <div className="lens-label">background galaxy</div>
          </Html>
          <Html position={[PANEL_POS.x - 1, PANEL_POS.y + PH / 2 + 1.1, PANEL_POS.z]} center style={{ pointerEvents: 'none' }}>
            <div className="lens-label">what earth sees</div>
          </Html>
        </>
      )}
    </group>
  )
}