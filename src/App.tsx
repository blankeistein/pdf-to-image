import { useState, useRef, useCallback, memo, type ChangeEvent, type DragEvent } from 'react'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import * as pdfjs from 'pdfjs-dist'
import JSZip from 'jszip'
import { saveAs } from 'file-saver'
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  useSortable,
  rectSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  UploadCloud,
  Download,
  FileDown,
  X,
  GripVertical,
  Loader2,
  FileText,
  Trash2,
  Lock,
  Unlock,
  RotateCcw,
  Crop,
} from 'lucide-react'

import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Slider } from '@/components/ui/slider'
import { Badge } from '@/components/ui/badge'
import { Separator } from '@/components/ui/separator'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

// Set up PDF.js worker
pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString()

// ─── Types ──────────────────────────────────────────────────────────────────

interface PageItem {
  id: string
  pageNum: number
  originalCanvas: HTMLCanvasElement
  canvas: HTMLCanvasElement
  dataUrl: string
}

type ImageFormat = 'jpeg' | 'png'

// ─── Helpers ────────────────────────────────────────────────────────────────

async function renderPage(page: PDFPageProxy, scale = 2): Promise<HTMLCanvasElement> {
  const viewport = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = viewport.width
  canvas.height = viewport.height
  const ctx = canvas.getContext('2d')!
  await page.render({ canvasContext: ctx, viewport }).promise
  return canvas
}

function resizeCanvas(source: HTMLCanvasElement, width: number, height: number): HTMLCanvasElement {
  if (source.width === width && source.height === height) return source
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(source, 0, 0, width, height)
  return canvas
}

function autoCropCanvas(
  source: HTMLCanvasElement,
  threshold = 30,
  padding = 0,
): HTMLCanvasElement {
  const w = source.width
  const h = source.height
  const ctx = source.getContext('2d')!
  const imageData = ctx.getImageData(0, 0, w, h)
  const data = imageData.data

  // Check if a pixel is "non-white" based on threshold
  const isContent = (i: number) => {
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    const a = data[i + 3]
    // Transparent pixels are not content
    if (a < 10) return false
    // Check distance from white (255,255,255)
    return (255 - r) > threshold || (255 - g) > threshold || (255 - b) > threshold
  }

  let top = 0, bottom = h - 1, left = 0, right = w - 1

  // Find top
  topScan:
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (isContent((y * w + x) * 4)) { top = y; break topScan }
    }
  }

  // Find bottom
  bottomScan:
  for (let y = h - 1; y >= top; y--) {
    for (let x = 0; x < w; x++) {
      if (isContent((y * w + x) * 4)) { bottom = y; break bottomScan }
    }
  }

  // Find left
  leftScan:
  for (let x = 0; x < w; x++) {
    for (let y = top; y <= bottom; y++) {
      if (isContent((y * w + x) * 4)) { left = x; break leftScan }
    }
  }

  // Find right
  rightScan:
  for (let x = w - 1; x >= left; x--) {
    for (let y = top; y <= bottom; y++) {
      if (isContent((y * w + x) * 4)) { right = x; break rightScan }
    }
  }

  // Apply padding
  const cropLeft = Math.max(0, left - padding)
  const cropTop = Math.max(0, top - padding)
  const cropRight = Math.min(w - 1, right + padding)
  const cropBottom = Math.min(h - 1, bottom + padding)

  const cropW = cropRight - cropLeft + 1
  const cropH = cropBottom - cropTop + 1

  // If crop is essentially the same size, return original
  if (cropW >= w - 2 && cropH >= h - 2) return source

  const cropped = document.createElement('canvas')
  cropped.width = cropW
  cropped.height = cropH
  const croppedCtx = cropped.getContext('2d')!
  croppedCtx.drawImage(source, cropLeft, cropTop, cropW, cropH, 0, 0, cropW, cropH)
  return cropped
}

function canvasToBlob(canvas: HTMLCanvasElement, format: ImageFormat, quality: number): Promise<Blob> {
  return new Promise((res) => {
    const mime = format === 'png' ? 'image/png' : 'image/jpeg'
    canvas.toBlob((blob) => res(blob!), mime, quality / 100)
  })
}

// ─── Sortable Page Card ──────────────────────────────────────────────────────

interface PageCardProps {
  item: PageItem
  format: ImageFormat
  quality: number
  outputWidth: number
  outputHeight: number
  onRemove: (id: string) => void
}

const PageCard = memo(function PageCard({ item, format, quality, outputWidth, outputHeight, onRemove }: PageCardProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: item.id })

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  }

  const handleDownload = async () => {
    const resized = resizeCanvas(item.canvas, outputWidth, outputHeight)
    const blob = await canvasToBlob(resized, format, quality)
    const ext = format === 'png' ? 'png' : 'jpg'
    saveAs(blob, `page-${item.pageNum}.${ext}`)
  }

  return (
    <Card
      ref={setNodeRef}
      style={style}
      className={cn(
        "gap-0 py-0 overflow-hidden transition-shadow",
        isDragging && "shadow-lg ring-2 ring-primary/20"
      )}
    >
      {/* Drag handle + page label */}
      <CardHeader className="flex-row items-center justify-between px-3 py-2 gap-0 bg-muted/50 border-b">
        <div className="flex items-center gap-2">
          <button
            {...attributes}
            {...listeners}
            className="text-muted-foreground hover:text-foreground cursor-grab active:cursor-grabbing p-0.5 rounded hover:bg-accent transition-colors"
          >
            <GripVertical className="size-4" />
          </button>
          <Badge variant="secondary" className="font-mono text-xs">
            {item.pageNum}
          </Badge>
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground hover:text-destructive"
              onClick={() => onRemove(item.id)}
            >
              <X className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Remove page</TooltipContent>
        </Tooltip>
      </CardHeader>

      {/* Preview */}
      <CardContent className="flex-1 p-2 flex items-center justify-center bg-muted/20">
        <img
          src={item.dataUrl}
          alt={`Page ${item.pageNum}`}
          className="max-h-48 w-auto object-contain rounded-md shadow-sm"
        />
      </CardContent>

      {/* Download button */}
      <CardFooter className="px-3 py-2 border-t">
        <Button
          variant="secondary"
          size="sm"
          className="w-full"
          onClick={handleDownload}
        >
          <FileDown className="size-3.5" />
          Download
        </Button>
      </CardFooter>
    </Card>
  )
})

// ─── Main App ────────────────────────────────────────────────────────────────

export default function App() {
  const [pages, setPages] = useState<PageItem[]>([])
  const [format, setFormat] = useState<ImageFormat>('jpeg')
  const [quality, setQuality] = useState(90)
  const [rangeFrom, setRangeFrom] = useState(1)
  const [rangeTo, setRangeTo] = useState(1)
  const [totalPages, setTotalPages] = useState(0)
  const [loading, setLoading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [fileName, setFileName] = useState('')
  const [outputWidth, setOutputWidth] = useState(0)
  const [outputHeight, setOutputHeight] = useState(0)
  const [ratioLocked, setRatioLocked] = useState(true)
  const [originalSize, setOriginalSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const [autoCropEnabled, setAutoCropEnabled] = useState(false)
  const [cropThreshold, setCropThreshold] = useState(30)
  const [cropPadding, setCropPadding] = useState(10)
  const [cropDialogOpen, setCropDialogOpen] = useState(false)
  const [tempThreshold, setTempThreshold] = useState(30)
  const [tempPadding, setTempPadding] = useState(10)
  const pdfDocRef = useRef<PDFDocumentProxy | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const sensors = useSensors(useSensor(PointerSensor))

  // ── Resize handlers ──
  const handleWidthChange = (w: number) => {
    if (w < 1) return
    setOutputWidth(w)
    if (ratioLocked && originalSize.w > 0) {
      const ratio = originalSize.h / originalSize.w
      setOutputHeight(Math.round(w * ratio))
    }
  }

  const handleHeightChange = (h: number) => {
    if (h < 1) return
    setOutputHeight(h)
    if (ratioLocked && originalSize.h > 0) {
      const ratio = originalSize.w / originalSize.h
      setOutputWidth(Math.round(h * ratio))
    }
  }

  const resetSize = () => {
    setOutputWidth(originalSize.w)
    setOutputHeight(originalSize.h)
  }

  // ── Apply crop to pages ──
  const applyCropToPages = (items: PageItem[], enabled: boolean, threshold: number, padding: number): PageItem[] => {
    return items.map((pg) => {
      const canvas = enabled
        ? autoCropCanvas(pg.originalCanvas, threshold, padding)
        : pg.originalCanvas
      return { ...pg, canvas, dataUrl: canvas.toDataURL() }
    })
  }

  const updateSizeFromPages = (items: PageItem[]) => {
    if (items.length > 0) {
      const first = items[0].canvas
      setOriginalSize({ w: first.width, h: first.height })
      setOutputWidth(first.width)
      setOutputHeight(first.height)
    }
  }

  // ── Render Range ──
  const renderRange = useCallback(async (pdf: PDFDocumentProxy, from: number, to: number) => {
    const newPages: PageItem[] = []
    for (let i = from; i <= to; i++) {
      const page = await pdf.getPage(i)
      const originalCanvas = await renderPage(page)
      const canvas = autoCropEnabled
        ? autoCropCanvas(originalCanvas, cropThreshold, cropPadding)
        : originalCanvas
      newPages.push({ id: `page-${i}-${Date.now()}`, pageNum: i, originalCanvas, canvas, dataUrl: canvas.toDataURL() })
    }
    updateSizeFromPages(newPages)
    setPages(newPages)
  }, [autoCropEnabled, cropPadding, cropThreshold])

  // ── Load PDF ──
  const loadPDF = useCallback(async (file: File) => {
    if (!file || file.type !== 'application/pdf') return
    setLoading(true)
    setPages([])
    setFileName(file.name)

    const arrayBuffer = await file.arrayBuffer()
    const pdf = await pdfjs.getDocument({ data: arrayBuffer }).promise
    pdfDocRef.current = pdf
    const total = pdf.numPages
    setTotalPages(total)
    setRangeFrom(1)
    setRangeTo(total)

    await renderRange(pdf, 1, total)
    setLoading(false)
  }, [renderRange])

  // ── Apply Range ──
  const applyRange = async () => {
    if (!pdfDocRef.current) return
    const from = Math.max(1, rangeFrom)
    const to = Math.min(totalPages, rangeTo)
    if (from > to) return
    setLoading(true)
    await renderRange(pdfDocRef.current, from, to)
    setLoading(false)
  }

  // ── File Input ──
  const onFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) loadPDF(file)
  }

  // ── Drag & Drop Upload ──
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragging(false)
    const file = e.dataTransfer.files?.[0]
    if (file) loadPDF(file)
  }

  // ── Remove page ──
  const removePage = (id: string) => setPages((p) => p.filter((pg) => pg.id !== id))

  // ── DnD reorder ──
  const handleDragEnd = (e: DragEndEvent) => {
    const { active, over } = e
    if (active.id !== over?.id) {
      setPages((p) => {
        const oldIdx = p.findIndex((x) => x.id === active.id)
        const newIdx = p.findIndex((x) => x.id === over!.id)
        return arrayMove(p, oldIdx, newIdx)
      })
    }
  }

  // ── Download All as ZIP ──
  const downloadZip = async () => {
    if (!pages.length) return
    const zip = new JSZip()
    const ext = format === 'png' ? 'png' : 'jpg'
    for (const pg of pages) {
      const resized = resizeCanvas(pg.canvas, outputWidth, outputHeight)
      const blob = await canvasToBlob(resized, format, quality)
      zip.file(`page-${pg.pageNum}.${ext}`, blob)
    }
    const content = await zip.generateAsync({ type: 'blob' })
    saveAs(content, `${fileName.replace('.pdf', '') || 'pdf-images'}.zip`)
  }

  // ── Toggle auto crop ──
  const toggleAutoCrop = () => {
    const next = !autoCropEnabled
    setAutoCropEnabled(next)
    const updated = applyCropToPages(pages, next, cropThreshold, cropPadding)
    updateSizeFromPages(updated)
    setPages(updated)
  }

  const openCropDialog = () => {
    setTempThreshold(cropThreshold)
    setTempPadding(cropPadding)
    setCropDialogOpen(true)
  }

  const applyCropDialog = () => {
    setCropThreshold(tempThreshold)
    setCropPadding(tempPadding)
    const shouldEnable = true
    setAutoCropEnabled(shouldEnable)
    const updated = applyCropToPages(pages, shouldEnable, tempThreshold, tempPadding)
    updateSizeFromPages(updated)
    setPages(updated)
    setCropDialogOpen(false)
  }

  const disableCrop = () => {
    setAutoCropEnabled(false)
    const updated = applyCropToPages(pages, false, cropThreshold, cropPadding)
    updateSizeFromPages(updated)
    setPages(updated)
    setCropDialogOpen(false)
  }

  // ── Reset ──
  const reset = () => {
    setPages([])
    setFileName('')
    setTotalPages(0)
    setAutoCropEnabled(false)
    pdfDocRef.current = null
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* ── Header ── */}
      <header className="sticky top-0 z-50 border-b bg-background/95 backdrop-blur supports-backdrop-filter:bg-background/60">
        <div className="max-w-6xl mx-auto flex items-center justify-between h-14 px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex items-center justify-center size-10 rounded-lg text-primary-foreground">
              <img src="/favicon.svg" alt="" />
            </div>
            <div>
              <h1 className="text-sm font-semibold tracking-tight leading-none">PDF to Image</h1>
              <p className="text-[11px] text-muted-foreground leading-none mt-0.5">Convert & Export</p>
            </div>
          </div>
          {fileName && (
            <Button variant="ghost" size="sm" onClick={reset} className="text-muted-foreground">
              <Trash2 className="size-3.5" />
              Clear
            </Button>
          )}
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-6 py-8 space-y-6">
        {/* ── Drop Zone ── */}
        {!fileName && (
          <Card
            onDragOver={(e: DragEvent<HTMLDivElement>) => { e.preventDefault(); setDragging(true) }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            onClick={() => fileInputRef.current?.click()}
            className={cn(
              "relative cursor-pointer border-dashed border-2 py-20 items-center justify-center transition-all group hover:shadow-md",
              dragging
                ? "border-primary bg-primary/5 shadow-md"
                : "border-muted-foreground/25 hover:border-primary/50"
            )}
          >
            <CardContent className="flex flex-col items-center gap-4 p-0">
              <div className={cn(
                "flex items-center justify-center size-16 rounded-2xl border-2 border-dashed transition-colors",
                dragging
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-muted-foreground/25 text-muted-foreground group-hover:border-primary/50 group-hover:text-primary"
              )}>
                <UploadCloud className="size-7" />
              </div>
              <div className="text-center space-y-1.5">
                <p className="font-semibold text-sm">Drop your PDF here</p>
                <p className="text-xs text-muted-foreground">
                  or <span className="text-primary underline underline-offset-4">click to browse</span>
                </p>
              </div>
              <Badge variant="outline" className="text-[10px] text-muted-foreground">
                PDF files only
              </Badge>
            </CardContent>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf"
              className="hidden"
              onChange={onFileChange}
            />
          </Card>
        )}

        {/* ── Toolbar ── */}
        {(fileName || loading) && (
          <Card className="gap-0 py-0">
            <CardContent className="p-4">
              <div className="flex flex-wrap items-end gap-6">
                {/* File info */}
                <div className="flex-1 min-w-48">
                  <div className="flex items-center gap-2 mb-1">
                    <FileText className="size-4 text-muted-foreground" />
                    <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">File</span>
                  </div>
                  <p className="text-sm font-semibold truncate">{fileName}</p>
                  {totalPages > 0 && (
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {totalPages} {totalPages === 1 ? 'page' : 'pages'}
                    </p>
                  )}
                </div>

                <Separator orientation="vertical" className="h-10 hidden sm:block" />

                {/* Page Range */}
                {totalPages > 0 && (
                  <div className="flex items-end gap-2">
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-muted-foreground">From</label>
                      <Input
                        type="number"
                        min={1}
                        max={totalPages}
                        value={rangeFrom}
                        onChange={(e) => setRangeFrom(Number(e.target.value))}
                        className="w-18 h-9 text-center"
                      />
                    </div>
                    <span className="text-sm text-muted-foreground pb-2">–</span>
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-muted-foreground">To</label>
                      <Input
                        type="number"
                        min={1}
                        max={totalPages}
                        value={rangeTo}
                        onChange={(e) => setRangeTo(Number(e.target.value))}
                        className="w-18 h-9 text-center"
                      />
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={applyRange}
                      disabled={loading}
                      className="h-9"
                    >
                      Apply
                    </Button>
                  </div>
                )}

                <Separator orientation="vertical" className="h-10 hidden md:block" />

                {/* Format toggle */}
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground">Format</label>
                  <ToggleGroup
                    type="single"
                    variant="outline"
                    value={format}
                    onValueChange={(v) => { if (v) setFormat(v as ImageFormat) }}
                    className="border rounded-md"
                  >
                    <ToggleGroupItem value="jpeg" className="text-xs font-semibold uppercase px-3 h-9 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">
                      JPEG
                    </ToggleGroupItem>
                    <ToggleGroupItem value="png" className="text-xs font-semibold uppercase px-3 h-9 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">
                      PNG
                    </ToggleGroupItem>
                  </ToggleGroup>
                </div>

                {/* Quality slider — JPEG only */}
                {format === 'jpeg' && (
                  <div className="min-w-36 space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-medium text-muted-foreground">Quality</label>
                      <Badge variant="secondary" className="text-[10px] font-mono tabular-nums">
                        {quality}%
                      </Badge>
                    </div>
                    <Slider
                      min={10}
                      max={100}
                      step={5}
                      value={[quality]}
                      onValueChange={([v]) => setQuality(v)}
                    />
                  </div>
                )}

                <Separator orientation="vertical" className="h-10 hidden md:block" />

                {/* Auto Crop */}
                {totalPages > 0 && (
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-muted-foreground">Crop</label>
                    <div className="flex items-center gap-1.5">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant={autoCropEnabled ? 'default' : 'outline'}
                            size="sm"
                            className="h-9 gap-1.5"
                            onClick={autoCropEnabled ? toggleAutoCrop : openCropDialog}
                          >
                            <Crop className="size-3.5" />
                            {autoCropEnabled ? 'On' : 'Off'}
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>{autoCropEnabled ? 'Click to disable' : 'Click to configure'}</TooltipContent>
                      </Tooltip>
                      {autoCropEnabled && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-9 text-muted-foreground"
                              onClick={openCropDialog}
                            >
                              <RotateCcw className="size-3.5" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>Adjust crop settings</TooltipContent>
                        </Tooltip>
                      )}
                    </div>
                  </div>
                )}

                <Separator orientation="vertical" className="h-10 hidden md:block" />

                {/* Resize */}
                {totalPages > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <label className="text-xs font-medium text-muted-foreground">Size</label>
                      {(outputWidth !== originalSize.w || outputHeight !== originalSize.h) && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-5 text-muted-foreground"
                              onClick={resetSize}
                            >
                              <RotateCcw className="size-3" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>Reset to original</TooltipContent>
                        </Tooltip>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Input
                        type="number"
                        min={1}
                        value={outputWidth}
                        onChange={(e) => handleWidthChange(Number(e.target.value))}
                        className="w-20 h-9 text-center tabular-nums"
                      />
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant={ratioLocked ? 'secondary' : 'ghost'}
                            size="icon"
                            className="size-9 shrink-0"
                            onClick={() => setRatioLocked(!ratioLocked)}
                          >
                            {ratioLocked ? <Lock className="size-3.5" /> : <Unlock className="size-3.5" />}
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>{ratioLocked ? 'Unlock aspect ratio' : 'Lock aspect ratio'}</TooltipContent>
                      </Tooltip>
                      <Input
                        type="number"
                        min={1}
                        value={outputHeight}
                        onChange={(e) => handleHeightChange(Number(e.target.value))}
                        className="w-20 h-9 text-center tabular-nums"
                      />
                      <Badge variant="outline" className="text-[10px] text-muted-foreground whitespace-nowrap">
                        px
                      </Badge>
                    </div>
                  </div>
                )}

                {/* Download ZIP */}
                {pages.length > 0 && (
                  <Button onClick={downloadZip} className="h-9">
                    <Download className="size-4" />
                    Download ZIP
                    <Badge variant="secondary" className="ml-1 text-[10px] bg-primary-foreground/20 text-primary-foreground">
                      {pages.length}
                    </Badge>
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        )}

        {/* ── Loading ── */}
        {loading && (
          <div className="flex flex-col items-center justify-center gap-3 py-20 text-muted-foreground">
            <Loader2 className="size-6 animate-spin text-primary" />
            <p className="text-sm font-medium">Rendering pages…</p>
          </div>
        )}

        {/* ── Page Grid ── */}
        {!loading && pages.length > 0 && (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <SortableContext items={pages.map((p) => p.id)} strategy={rectSortingStrategy}>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                {pages.map((item) => (
                  <PageCard
                    key={item.id}
                    item={item}
                    format={format}
                    quality={quality}
                    outputWidth={outputWidth}
                    outputHeight={outputHeight}
                    onRemove={removePage}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        )}
      </main>

      {/* ── Auto Crop Dialog ── */}
      <Dialog open={cropDialogOpen} onOpenChange={setCropDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Crop className="size-5" />
              Auto Crop Settings
            </DialogTitle>
            <DialogDescription>
              Automatically remove white margins from all pages. Adjust the
              threshold and padding to fine‑tune the result.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-6 py-2">
            {/* Threshold */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium">Threshold</p>
                  <p className="text-xs text-muted-foreground">
                    How far from pure white a pixel must be to count as content
                  </p>
                </div>
                <Badge variant="secondary" className="font-mono tabular-nums text-xs">
                  {tempThreshold}
                </Badge>
              </div>
              <Slider
                min={5}
                max={100}
                step={5}
                value={[tempThreshold]}
                onValueChange={([v]) => setTempThreshold(v)}
              />
            </div>

            {/* Padding */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium">Padding</p>
                  <p className="text-xs text-muted-foreground">
                    Extra margin around the cropped content area
                  </p>
                </div>
                <Badge variant="secondary" className="font-mono tabular-nums text-xs">
                  {tempPadding}px
                </Badge>
              </div>
              <Slider
                min={0}
                max={50}
                step={2}
                value={[tempPadding]}
                onValueChange={([v]) => setTempPadding(v)}
              />
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            {autoCropEnabled && (
              <Button variant="outline" onClick={disableCrop} className="text-destructive">
                Disable Crop
              </Button>
            )}
            <Button onClick={applyCropDialog}>
              <Crop className="size-4" />
              Apply Crop
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}