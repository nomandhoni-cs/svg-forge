import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";

import { Button } from "./components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./components/ui/card";
import { Label } from "./components/ui/label";
import { Slider } from "./components/ui/slider";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./components/ui/tabs";
import { Switch } from "./components/ui/switch";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./components/ui/tooltip";

import {
  Upload,
  Download,
  Settings,
  Image as ImageIcon,
  RefreshCw,
  ZoomIn,
  ZoomOut,
  Maximize2,
  RotateCcw,
  Copy,
  Columns,
  Split,
  Eye,
} from "lucide-react";

import "./App.css";

type ViewMode = "side-by-side" | "overlay";

interface ConversionConfig {
  color_mode: string; // "color" | "bw"
  hierarchical: string; // "stacked" | "cutout"
  mode: string; // "spline" | "polygon" | "pixel" (ignored by backend; default spline)
  filter_speckle: number;
  color_precision: number;
  layer_difference: number;
  corner_threshold: number;
  length_threshold: number;
  max_iterations: number;
  splice_threshold: number;
  path_precision?: number;
}

const DEFAULT_CONFIG: ConversionConfig = {
  color_mode: "color",
  hierarchical: "stacked",
  mode: "spline",
  filter_speckle: 4,
  color_precision: 6,
  layer_difference: 16,
  corner_threshold: 60,
  length_threshold: 4.0,
  max_iterations: 10,
  splice_threshold: 45,
  path_precision: 2,
};

type SvgStats = {
  paths: number;
  commands: number;
  sizeKB: number;
};

function useDebouncedEffect(effect: () => void, deps: any[], delay = 400) {
  useEffect(() => {
    const id = setTimeout(effect, delay);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, delay]);
}

function parseSvgStats(svg: string | null): SvgStats | null {
  if (!svg) return null;
  const paths = (svg.match(/<path[\s>]/gi) || []).length;
  const commands = (svg.match(/[MLCQZmlcqz]/g) || []).length;
  const sizeKB = Math.max(1, Math.round(new Blob([svg]).size / 1024));
  return { paths, commands, sizeKB };
}

function clsx(...classes: (string | false | undefined)[]) {
  return classes.filter(Boolean).join(" ");
}

/**
 * ZoomPanViewer: zoom & pan for arbitrary content.
 * - For images: pass imageSrc
 * - For SVG: pass svgContent (rendered inline)
 */
function ZoomPanViewer({
  imageSrc,
  svgContent,
  checkerboard = true,
  className,
  onFitComputed,
}: {
  imageSrc?: string | null;
  svgContent?: string | null;
  checkerboard?: boolean;
  className?: string;
  onFitComputed?: (fitScale: number) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);

  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const panStart = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  // Recompute fit on content change
  const fitToScreen = useCallback(() => {
    const container = containerRef.current;
    const inner = innerRef.current;
    if (!container || !inner) return;

    // Try to read content bounding box
    const svgEl = inner.querySelector("svg") as SVGSVGElement | null;

    let contentWidth = 0;
    let contentHeight = 0;

    if (svgEl) {
      // Prefer viewBox if present
      const vb = svgEl.getAttribute("viewBox");
      if (vb) {
        const nums = vb.split(/\s+/).map(parseFloat);
        if (nums.length === 4 && nums.every((n) => !isNaN(n))) {
          contentWidth = nums[2];
          contentHeight = nums[3];
        }
      }
      if ((!contentWidth || !contentHeight) && svgEl) {
        const wAttr = svgEl.getAttribute("width");
        const hAttr = svgEl.getAttribute("height");
        const w = wAttr ? parseFloat(wAttr) : NaN;
        const h = hAttr ? parseFloat(hAttr) : NaN;
        if (!isNaN(w) && !isNaN(h)) {
          contentWidth = w;
          contentHeight = h;
        }
      }
      // Fallback if nothing available
      if (!contentWidth || !contentHeight) {
        const bbox = svgEl.getBBox();
        contentWidth = bbox.width || 1000;
        contentHeight = bbox.height || 1000;
      }
    } else {
      const imgEl = inner.querySelector("img") as HTMLImageElement | null;
      if (imgEl && imgEl.naturalWidth && imgEl.naturalHeight) {
        contentWidth = imgEl.naturalWidth;
        contentHeight = imgEl.naturalHeight;
      } else {
        // Render size fallback
        const rect = inner.getBoundingClientRect();
        contentWidth = rect.width || 1000;
        contentHeight = rect.height || 800;
      }
    }

    const { clientWidth, clientHeight } = container;
    const fitScale = Math.min(
      clientWidth / (contentWidth || 1),
      clientHeight / (contentHeight || 1)
    );

    setScale(fitScale);
    setOffset({
      x: (clientWidth - contentWidth * fitScale) / 2,
      y: (clientHeight - contentHeight * fitScale) / 2,
    });
    if (onFitComputed) onFitComputed(fitScale);
  }, [onFitComputed]);

  useEffect(() => {
    fitToScreen();
  }, [imageSrc, svgContent, fitToScreen]);

  useEffect(() => {
    const ro = new ResizeObserver(() => fitToScreen());
    if (containerRef.current) ro.observe(containerRef.current);
    return () => ro.disconnect();
  }, [fitToScreen]);

  const onWheel = useCallback((e: React.WheelEvent) => {
    e.preventDefault();
    const container = containerRef.current;
    if (!container) return;

    const delta = e.deltaY;
    const zoomIntensity = 0.0015; // smooth zoom
    const newScale = Math.min(10, Math.max(0.05, scale * (1 - delta * zoomIntensity)));

    // zoom relative to cursor position
    const rect = container.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;

    const xRel = (cx - offset.x) / scale;
    const yRel = (cy - offset.y) / scale;

    const nx = cx - xRel * newScale;
    const ny = cy - yRel * newScale;

    setScale(newScale);
    setOffset({ x: nx, y: ny });
  }, [scale, offset]);

  const onMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsPanning(true);
    panStart.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
  }, [offset]);

  const onMouseMove = useCallback((e: React.MouseEvent) => {
    if (!isPanning || !panStart.current) return;
    const dx = e.clientX - panStart.current.x;
    const dy = e.clientY - panStart.current.y;
    setOffset({ x: panStart.current.ox + dx, y: panStart.current.oy + dy });
  }, [isPanning]);

  const onMouseUp = useCallback(() => {
    setIsPanning(false);
    panStart.current = null;
  }, []);

  const zoomIn = useCallback(() => {
    setScale((s) => Math.min(10, s * 1.2));
  }, []);
  const zoomOut = useCallback(() => {
    setScale((s) => Math.max(0.05, s / 1.2));
  }, []);
  const reset = useCallback(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, []);

  const setZoom = useCallback((val: number) => setScale(val), []);

  return (
    <div className={clsx("relative w-full h-[600px] border rounded-lg overflow-hidden", className)}>
      {/* Toolbar overlay */}
      <div className="absolute top-2 right-2 z-10 flex items-center gap-2 bg-background/80 backdrop-blur px-2 py-1 rounded-md shadow-sm">
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button size="icon" variant="ghost" onClick={zoomOut}>
                <ZoomOut className="w-4 h-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Zoom out</TooltipContent>
          </Tooltip>
          <div className="w-40 px-2">
            <Slider
              value={[scale]}
              onValueChange={([v]) => setZoom(v)}
              min={0.05}
              max={6}
              step={0.01}
            />
            <div className="text-xs text-muted-foreground text-center">{Math.round(scale * 100)}%</div>
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button size="icon" variant="ghost" onClick={zoomIn}>
                <ZoomIn className="w-4 h-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Zoom in</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button size="icon" variant="ghost" onClick={fitToScreen}>
                <Maximize2 className="w-4 h-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Fit</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button size="icon" variant="ghost" onClick={reset}>
                <RotateCcw className="w-4 h-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Reset</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>

      <div
        ref={containerRef}
        className={clsx(
          "w-full h-full",
          checkerboard
            ? "bg-[linear-gradient(45deg,_#f3f4f6_25%,_transparent_25%),linear-gradient(-45deg,_#f3f4f6_25%,_transparent_25%),linear-gradient(45deg,_transparent_75%,_#f3f4f6_75%),linear-gradient(-45deg,_transparent_75%,_#f3f4f6_75%)] bg-[length:20px_20px] bg-[position:0_0,0_10px,10px_-10px,-10px_0px]"
            : "bg-gray-50"
        )}
        onWheel={onWheel}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseLeave={onMouseUp}
        onMouseUp={onMouseUp}
      >
        <div
          ref={innerRef}
          style={{
            transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
            transformOrigin: "top left",
            width: "max-content",
            height: "max-content",
          }}
        >
          {imageSrc && (
            <img src={imageSrc} alt="Original" draggable={false} className="block max-w-none" />
          )}
          {svgContent && (
            <div
              className="[&_svg]:block [&_svg]:max-w-none"
              dangerouslySetInnerHTML={{ __html: svgContent }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function App() {
  const [originalImage, setOriginalImage] = useState<string | null>(null);
  const [svgContent, setSvgContent] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [config, setConfig] = useState<ConversionConfig>(() => {
    // restore from localStorage
    try {
      const raw = localStorage.getItem("vtracer-config");
      return raw ? { ...DEFAULT_CONFIG, ...JSON.parse(raw) } : DEFAULT_CONFIG;
    } catch {
      return DEFAULT_CONFIG;
    }
  });

  const [autoUpdate, setAutoUpdate] = useState(true);
  const [viewMode, setViewMode] = useState<ViewMode>("side-by-side");
  const [checkerboard, setCheckerboard] = useState(true);
  const [overlaySplit, setOverlaySplit] = useState(50); // for overlay compare

  const conversionGen = useRef(0);

  const svgStats = useMemo(() => parseSvgStats(svgContent), [svgContent]);

  useEffect(() => {
    localStorage.setItem("vtracer-config", JSON.stringify(config));
  }, [config]);

  const handleImageUpload = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file && file.type.startsWith("image/")) {
      const reader = new FileReader();
      reader.onload = (e) => {
        const result = e.target?.result as string;
        setOriginalImage(result);
        setSvgContent(null);
        setError(null);
      };
      reader.readAsDataURL(file);
    }
  }, []);

  const handleDrop = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file && file.type.startsWith("image/")) {
      const reader = new FileReader();
      reader.onload = (e) => {
        const result = e.target?.result as string;
        setOriginalImage(result);
        setSvgContent(null);
        setError(null);
      };
      reader.readAsDataURL(file);
    }
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
  }, []);

  const runConversion = useCallback(async () => {
    if (!originalImage) return;
    const myGen = ++conversionGen.current;
    setIsProcessing(true);
    setError(null);
    try {
      const result = await invoke<string>("convert_to_svg", {
        imageData: originalImage,
        config,
      });
      // ignore stale responses
      if (myGen !== conversionGen.current) return;
      setSvgContent(result);
    } catch (err: any) {
      if (myGen !== conversionGen.current) return;
      setError(String(err));
      console.error("Conversion error:", err);
    } finally {
      if (myGen === conversionGen.current) {
        setIsProcessing(false);
      }
    }
  }, [originalImage, config]);

  // Debounced live update on settings change
  useDebouncedEffect(() => {
    if (!autoUpdate || !originalImage) return;
    runConversion();
  }, [config, originalImage, autoUpdate], 450);

  const saveSvg = useCallback(async () => {
    if (!svgContent) return;
    try {
      const filePath = await save({
        filters: [{ name: "SVG", extensions: ["svg"] }],
        defaultPath: "output.svg",
      });
      if (filePath) {
        await invoke("save_svg", { svgContent, filePath });
      }
    } catch (err) {
      setError(String(err));
      console.error("Save error:", err);
    }
  }, [svgContent]);

  const copySvg = useCallback(async () => {
    if (!svgContent) return;
    try {
      await navigator.clipboard.writeText(svgContent);
    } catch (e) {
      // Fallback: do nothing (Tauri usually allows clipboard)
      console.warn("Clipboard failed:", e);
    }
  }, [svgContent]);

  const resetSettings = useCallback(() => setConfig({ ...DEFAULT_CONFIG }), []);

  const setPreset = useCallback((preset: "photo" | "poster" | "bw") => {
    if (preset === "bw") {
      setConfig((c) => ({
        ...c,
        color_mode: "bw",
        hierarchical: "stacked",
        filter_speckle: 2,
        corner_threshold: 70,
        length_threshold: 3.5,
        splice_threshold: 35,
        color_precision: 6,
        layer_difference: 16,
        max_iterations: 10,
      }));
    } else if (preset === "poster") {
      setConfig((c) => ({
        ...c,
        color_mode: "color",
        hierarchical: "cutout",
        color_precision: 4,
        layer_difference: 24,
        filter_speckle: 6,
        corner_threshold: 60,
        length_threshold: 4.5,
        splice_threshold: 40,
        max_iterations: 10,
      }));
    } else {
      // photo
      setConfig((c) => ({
        ...c,
        color_mode: "color",
        hierarchical: "stacked",
        color_precision: 6,
        layer_difference: 16,
        filter_speckle: 4,
        corner_threshold: 60,
        length_threshold: 4.0,
        splice_threshold: 45,
        max_iterations: 10,
      }));
    }
  }, []);

  const canConvert = Boolean(originalImage);
  const hasResult = Boolean(svgContent);

  return (
    <TooltipProvider>
      <div className="min-h-screen bg-background p-4">
        <div className="container mx-auto max-w-7xl">
          <header className="flex items-center justify-between mb-6">
            <h1 className="text-3xl md:text-4xl font-semibold tracking-tight">SVG Forge</h1>
            <div className="flex items-center gap-2">
              <Select value={viewMode} onValueChange={(v) => setViewMode(v as ViewMode)}>
                <SelectTrigger className="w-[160px]">
                  <SelectValue placeholder="View Mode" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="side-by-side">
                    <div className="flex items-center gap-2"><Columns className="w-4 h-4" /> Side by side</div>
                  </SelectItem>
                  <SelectItem value="overlay">
                    <div className="flex items-center gap-2"><Split className="w-4 h-4" /> Overlay compare</div>
                  </SelectItem>
                </SelectContent>
              </Select>

              <div className="flex items-center gap-2 px-3 py-1.5 border rounded-md">
                <Label htmlFor="auto-update" className="text-sm mr-2">Auto update</Label>
                <Switch id="auto-update" checked={autoUpdate} onCheckedChange={setAutoUpdate} />
              </div>

              <div className="flex items-center gap-2 px-3 py-1.5 border rounded-md">
                <Label htmlFor="checker" className="text-sm mr-2">Checkerboard</Label>
                <Switch id="checker" checked={checkerboard} onCheckedChange={setCheckerboard} />
              </div>

              <Button variant="ghost" size="sm" onClick={resetSettings} title="Reset settings">
                <RefreshCw className="w-4 h-4" />
              </Button>
            </div>
          </header>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Settings Panel */}
            <Card className="lg:col-span-1">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Settings className="w-5 h-5" />
                  Tracing Settings
                </CardTitle>
                <CardDescription>Tune VTracer to your image</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between">
                  <Label>Preset</Label>
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" onClick={() => setPreset("photo")}>Photo</Button>
                    <Button variant="outline" size="sm" onClick={() => setPreset("poster")}>Poster</Button>
                    <Button variant="outline" size="sm" onClick={() => setPreset("bw")}>B/W</Button>
                  </div>
                </div>

                <div className="space-y-2">
                  <Label>Tracing Mode</Label>
                  <Select value={config.mode} onValueChange={(value) => setConfig({ ...config, mode: value })}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="spline">Spline (smooth)</SelectItem>
                      <SelectItem value="polygon">Polygon</SelectItem>
                      <SelectItem value="pixel">Pixel</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">Note: mode is kept for UI; backend uses spline by default.</p>
                </div>

                <div className="space-y-2">
                  <Label>Color Mode</Label>
                  <Select
                    value={config.color_mode}
                    onValueChange={(value) => setConfig({ ...config, color_mode: value })}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="color">Color</SelectItem>
                      <SelectItem value="bw">Black & White</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label>Hierarchical</Label>
                  <Select
                    value={config.hierarchical}
                    onValueChange={(value) => setConfig({ ...config, hierarchical: value })}
                    disabled={config.color_mode === "bw"}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="stacked">Stacked</SelectItem>
                      <SelectItem value="cutout">Cutout</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label>Filter Speckle: {config.filter_speckle}px</Label>
                  <Slider
                    value={[config.filter_speckle]}
                    onValueChange={([value]) => setConfig({ ...config, filter_speckle: value })}
                    min={0}
                    max={20}
                    step={1}
                  />
                </div>

                <div className="space-y-2">
                  <Label>Color Precision: {config.color_precision}</Label>
                  <Slider
                    value={[config.color_precision]}
                    onValueChange={([value]) => setConfig({ ...config, color_precision: value })}
                    min={1}
                    max={8}
                    step={1}
                    disabled={config.color_mode === "bw"}
                  />
                </div>

                <div className="space-y-2">
                  <Label>Layer Difference: {config.layer_difference}</Label>
                  <Slider
                    value={[config.layer_difference]}
                    onValueChange={([value]) => setConfig({ ...config, layer_difference: value })}
                    min={1}
                    max={256}
                    step={1}
                    disabled={config.color_mode === "bw"}
                  />
                </div>

                <div className="space-y-2">
                  <Label>Corner Threshold: {config.corner_threshold}°</Label>
                  <Slider
                    value={[config.corner_threshold]}
                    onValueChange={([value]) => setConfig({ ...config, corner_threshold: value })}
                    min={10}
                    max={180}
                    step={5}
                  />
                </div>

                <div className="space-y-2">
                  <Label>Length Threshold: {config.length_threshold}</Label>
                  <Slider
                    value={[config.length_threshold]}
                    onValueChange={([value]) => setConfig({ ...config, length_threshold: value })}
                    min={1}
                    max={12}
                    step={0.5}
                  />
                </div>

                <div className="space-y-2">
                  <Label>Max Iterations: {config.max_iterations}</Label>
                  <Slider
                    value={[config.max_iterations]}
                    onValueChange={([value]) => setConfig({ ...config, max_iterations: value })}
                    min={1}
                    max={20}
                    step={1}
                  />
                </div>

                <div className="space-y-2">
                  <Label>Splice Threshold: {config.splice_threshold}°</Label>
                  <Slider
                    value={[config.splice_threshold]}
                    onValueChange={([value]) => setConfig({ ...config, splice_threshold: value })}
                    min={10}
                    max={90}
                    step={5}
                  />
                </div>

                <div className="space-y-2">
                  <Label>Path Precision: {config.path_precision ?? 2}</Label>
                  <Slider
                    value={[config.path_precision ?? 2]}
                    onValueChange={([value]) => setConfig({ ...config, path_precision: value })}
                    min={0}
                    max={10}
                    step={1}
                  />
                </div>

                <div className="flex gap-2">
                  <Button
                    onClick={runConversion}
                    className="flex-1"
                    disabled={!canConvert || isProcessing}
                  >
                    {isProcessing ? "Converting..." : "Convert"}
                  </Button>
                  {hasResult && (
                    <>
                      <Button variant="outline" onClick={saveSvg}>
                        <Download className="w-4 h-4 mr-2" />
                        Save
                      </Button>
                      <Button variant="outline" onClick={copySvg}>
                        <Copy className="w-4 h-4 mr-2" />
                        Copy SVG
                      </Button>
                    </>
                  )}
                </div>
              </CardContent>
            </Card>

            {/* Main Content */}
            <Card className="lg:col-span-2">
              <CardHeader className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle>Preview</CardTitle>
                    <CardDescription>
                      Upload an image and adjust settings. Drag to pan, scroll to zoom.
                    </CardDescription>
                  </div>
                  {svgStats && (
                    <div className="text-xs text-muted-foreground">
                      <div>Paths: {svgStats.paths}</div>
                      <div>Commands: {svgStats.commands}</div>
                      <div>Size: ~{svgStats.sizeKB} KB</div>
                    </div>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                {!originalImage ? (
                  <div
                    className="border-2 border-dashed border-gray-300 rounded-lg p-10 text-center hover:border-gray-400 transition-colors"
                    onDrop={handleDrop}
                    onDragOver={handleDragOver}
                  >
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleImageUpload}
                      className="hidden"
                      id="image-upload"
                    />
                    <label htmlFor="image-upload" className="cursor-pointer flex flex-col items-center">
                      <Upload className="w-12 h-12 text-gray-400 mb-4" />
                      <span className="text-sm text-gray-600">Click to upload or drag and drop</span>
                      <span className="text-xs text-gray-500 mt-1">PNG, JPG, WEBP</span>
                    </label>
                  </div>
                ) : (
                  <>
                    {viewMode === "side-by-side" && (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                          <div className="flex items-center gap-2 mb-2 text-sm text-muted-foreground">
                            <ImageIcon className="w-4 h-4" />
                            Original
                          </div>
                          <ZoomPanViewer imageSrc={originalImage} checkerboard={checkerboard} />
                        </div>
                        <div>
                          <div className="flex items-center gap-2 mb-2 text-sm text-muted-foreground">
                            <Eye className="w-4 h-4" />
                            SVG Result
                          </div>
                          {hasResult ? (
                            <ZoomPanViewer svgContent={svgContent} checkerboard={checkerboard} />
                          ) : (
                            <div className="h-[600px] border rounded-lg grid place-items-center text-sm text-muted-foreground">
                              {isProcessing ? "Converting…" : "No result yet"}
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {viewMode === "overlay" && (
                      <div className="relative">
                        <div className="flex items-center gap-2 mb-2 text-sm text-muted-foreground">
                          <Columns className="w-4 h-4" />
                          Overlay compare
                          <div className="flex-1 mx-4">
                            <Slider
                              value={[overlaySplit]}
                              onValueChange={([v]) => setOverlaySplit(v)}
                              min={0}
                              max={100}
                              step={1}
                            />
                          </div>
                          <span className="text-xs">{overlaySplit}%</span>
                        </div>

                        <div className="relative h-[600px] border rounded-lg overflow-hidden">
                          {/* Base layer: SVG or placeholder */}
                          {hasResult ? (
                            <ZoomPanViewer svgContent={svgContent} checkerboard={checkerboard} className="absolute inset-0" />
                          ) : (
                            <div className="absolute inset-0 grid place-items-center text-sm text-muted-foreground">
                              {isProcessing ? "Converting…" : "No result yet"}
                            </div>
                          )}

                          {/* Top layer: Original with clip */}
                          <div
                            className="absolute inset-0 pointer-events-none"
                            style={{
                              clipPath: `inset(0 ${100 - overlaySplit}% 0 0)`,
                            }}
                          >
                            <ZoomPanViewer imageSrc={originalImage} checkerboard={checkerboard} />
                          </div>
                        </div>
                      </div>
                    )}
                  </>
                )}

                {error && (
                  <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded mt-4">
                    {error}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}

export default App;