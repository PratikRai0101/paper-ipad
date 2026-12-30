/**
 * Shared structural types for the PencilTools feature modules.
 *
 * Runtime-free: this file only carries JSDoc typedefs plus an empty export so
 * TypeScript treats it as a module. Submodules import these via JSDoc type
 * references only, keeping the runtime dependency graph acyclic.
 */

/**
 * @typedef {HTMLElement | SVGElement} DomNode
 */

/**
 * @typedef {Object} Camera
 * @property {number} tx
 * @property {number} ty
 * @property {number} scale
 */

/**
 * @typedef {Object} RectBox
 * @property {number} x
 * @property {number} y
 * @property {number} w
 * @property {number} h
 */

/**
 * @typedef {Object} SnapGuide
 * @property {'x' | 'y'} axis
 * @property {number} pos
 */

/**
 * @typedef {Object} StrokePoint
 * @property {number} x
 * @property {number} y
 * @property {number} cx
 * @property {number} cy
 */

/**
 * @typedef {Object} PenPoint
 * @property {number} x
 * @property {number} y
 * @property {number} inX
 * @property {number} inY
 * @property {number} outX
 * @property {number} outY
 * @property {boolean} smooth
 */

/**
 * @typedef {Object} PenDrag
 * @property {'new' | 'close' | 'finish' | 'anchor' | 'in' | 'out' | 'segment'} kind
 * @property {number} x
 * @property {number} y
 * @property {number} [index]
 * @property {boolean} [moved]
 * @property {boolean} [breakSymmetry]
 * @property {unknown} [step]
 */

/**
 * @typedef {Object} PenState
 * @property {'draw' | 'edit'} mode
 * @property {PenPoint[]} points
 * @property {PenDrag | null} [drag]
 * @property {number | null} [selected]
 * @property {string} [parentId]
 * @property {number} [downAt]
 * @property {{ x: number, y: number }} [cursor]
 * @property {string} [nodeId]
 * @property {number} [index]
 * @property {string | null} [d]
 * @property {boolean} [closed]
 */

/**
 * @typedef {Object} Modifiers
 * @property {boolean} shift
 * @property {boolean} alt
 * @property {boolean} agent
 */

/**
 * @typedef {Object} HoverState
 * @property {number} x
 * @property {number} y
 * @property {number} z
 * @property {number} alt
 * @property {number} az
 * @property {boolean} active
 * @property {DomNode | null} target
 */

/**
 * @typedef {Object} DrillState
 * @property {boolean} active
 * @property {boolean} [modalOpen]
 * @property {DomNode[]} stack
 * @property {number} level
 * @property {number} force
 * @property {number} [anchorX]
 * @property {number} [anchorY]
 * @property {boolean} [isManualHold]
 */

/**
 * @typedef {Object} ShaderStart
 * @property {string | undefined} angle
 * @property {string | undefined} tilt
 * @property {string | null | undefined} chipText
 */

/**
 * @typedef {Object} SteeringState
 * @property {DomNode} el
 * @property {number} startedAt
 * @property {ShaderStart} start
 * @property {{ angle: string, tilt: string } | null} latest
 */

/**
 * @typedef {Object} SceneApi
 * @property {DomNode | null} selectedEl
 * @property {() => void} snapshot
 * @property {() => boolean} undo
 * @property {() => boolean} redo
 * @property {(el: Element | null) => void} select
 * @property {(el: Element, shaderType: string, angle?: number, tilt?: number, skipSnapshot?: boolean) => void} applyShaderToNode
 * @property {() => unknown} makeStep
 * @property {(step: unknown) => void} pushStep
 */

/**
 * @typedef {Object} ShaderEngineApi
 * @property {(canvas: HTMLCanvasElement, patch: { angle?: number, tilt?: number, instant?: boolean }) => void} update
 * @property {(canvas: HTMLCanvasElement, nx: number, ny: number, strength?: number) => unknown} setPointer
 */

/**
 * @typedef {Object} ToolApp
 * @property {HTMLElement} stageEl
 * @property {HTMLElement} worldEl
 * @property {Camera} camera
 * @property {SceneApi} scene
 * @property {ShaderEngineApi} shaderEngine
 * @property {(tab: string) => void} setLeftTab
 * @property {(message: string) => void} showToast
 * @property {() => void} onSceneMutated
 * @property {() => void} syncInspectorValues
 * @property {() => void} syncNativeExclusions
 * @property {() => void} remixSelection
 */

/**
 * @typedef {Object} ToolHost
 * @property {ToolApp} app
 * @property {PenState | null} pen
 * @property {string} activeTool
 * @property {string[]} radialSlots
 * @property {number} hoveredRadialIdx
 * @property {Modifiers} modifiers
 * @property {StrokePoint[]} strokePoints
 * @property {boolean} isDrawing
 * @property {HoverState} hoverState
 * @property {number} smoothZ
 * @property {number} displayMm
 * @property {string} _lastHoverRenderKey
 * @property {DomNode | null} _lastHoverTarget
 * @property {DrillState} drillState
 * @property {RectBox | null} draftRect
 * @property {RectBox | null} marqueeRect
 * @property {HTMLElement[]} multiSelected
 * @property {SnapGuide[]} snapGuides
 * @property {DomNode | null} lassoTarget
 * @property {number | null} lastSnapAngle
 * @property {number} lastAngleAudioTs
 * @property {SteeringState | null} _steering
 * @property {boolean} _steeringBlocked
 * @property {ReturnType<typeof setTimeout> | undefined} _drillHideTimer
 * @property {DOMRect | undefined} _cachedStageRect
 * @property {number | undefined} _stageRectTs
 * @property {number | undefined} _lastShaderHudTs
 * @property {HTMLCanvasElement | null} _particleCanvas
 * @property {(kind: string, step?: number) => void} emitAudio
 * @property {(tool: string) => void} setTool
 * @property {() => void} renderOverlay
 * @property {(options?: { passingBy?: boolean }) => void} finishSteering
 * @property {(options?: { discard?: boolean }) => void} interruptSteering
 * @property {() => void} cancelSteering
 * @property {(targetEl: Element | null | undefined, azimuthDeg: number, altitudeDeg: number, lightweight?: boolean) => void} applyTiltAzimuthScrub
 * @property {() => void} closeDrillModal
 * @property {() => void} hideRadial
 * @property {() => void} renderRadialItems
 * @property {() => void} renderRadialEditor
 * @property {(slots: string[]) => void} saveRadialSlots
 * @property {(actionId: string) => void} executeRadialAction
 * @property {(clientX?: number, clientY?: number, overEl?: Element | null) => void} updateParticlePointer
 * @property {() => void} finishPen
 * @property {() => void} cancelPen
 * @property {() => void} penUp
 * @property {() => boolean} undoPenPoint
 * @property {(clientX: number, clientY: number) => DomNode | null} _hitNode
 * @property {() => void} _clearHoverXRay
 * @property {(clientX: number, clientY: number) => void} _updateRadialHover
 * @property {(el: Element | null | undefined) => HTMLCanvasElement | null} _steerableCanvas
 * @property {(el: Element | null | undefined) => void} _beginSteering
 * @property {(pts: StrokePoint[]) => void} _finishAgentLasso
 * @property {(sr: DOMRect) => string} _penOverlay
 * @property {() => void} _syncPenBar
 */

export {};
