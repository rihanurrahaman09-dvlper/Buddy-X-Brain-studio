import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { CheckCircle2, Lock, RefreshCw, ScanFace, SwitchCamera, UserPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useOptionalVisionContext } from "../context/VisionContext";
import type { TrackedFace } from "../types/face.types";
import { FaceOverlay } from "./FaceOverlay";

export interface InlineCameraFacePanelProps {
  stream: MediaStream;
  facingMode: "user" | "environment";
  onFlipCamera: () => void;
  onStopCamera: () => void;
  compact?: boolean;
  /** Optional ref mirror so parent components can keep reading live video frames for Gemini Live. */
  videoRefCallback?: (el: HTMLVideoElement | null) => void;
}

function isUnknownTrack(track: TrackedFace): boolean {
  return (
    track.confirmed &&
    track.match.state !== "HIGH_CONFIDENCE_MATCH" &&
    track.match.state !== "LOW_QUALITY_FACE"
  );
}

/**
 * Embedded live face recognition panel rendered directly inside BuddyX's own live camera preview.
 * Shares the exact same VisionContext MediaPipe + SFace pipeline, owner lock, and per-person storage
 * as /vision with zero duplicate model instances or conflicting camera streams.
 */
export function InlineCameraFacePanel({
  stream,
  facingMode,
  onFlipCamera,
  onStopCamera,
  compact = false,
  videoRefCallback,
}: InlineCameraFacePanelProps) {
  const vision = useOptionalVisionContext();
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const [enrollingTrackId, setEnrollingTrackId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [relationship, setRelationship] = useState("Friend");
  const [consent, setConsent] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [scanningPulse, setScanningPulse] = useState(false);

  const attachExternalCamera = vision?.attachExternalCamera;

  useEffect(() => {
    const el = videoElRef.current;
    if (!el) return;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    void el.play().catch(() => {});
    videoRefCallback?.(el);
    if (attachExternalCamera) {
      void attachExternalCamera(el, stream);
    }
    return () => {
      videoRefCallback?.(null);
      if (attachExternalCamera) {
        void attachExternalCamera(null, null);
      }
    };
  }, [attachExternalCamera, stream, videoRefCallback]);

  const tracks = useMemo(() => vision?.tracks ?? [], [vision?.tracks]);
  const unknownTracks = useMemo(() => tracks.filter(isUnknownTrack), [tracks]);
  const ownerProfile = vision?.ownerProfile ?? null;
  const ownerEditAuthorized = vision?.ownerEditAuthorized ?? false;
  const mirrored = facingMode === "user";

  const statusText = useMemo(() => {
    if (!vision) return "Live Cam";
    if (vision.modelHealth.detector === "loading") return "Loading face AI…";
    if (vision.modelHealth.detector === "unavailable") return "Detector unavailable";
    if (tracks.length === 0) return "No face in frame";
    const matched = tracks.filter((t) => t.match.state === "HIGH_CONFIDENCE_MATCH").length;
    if (matched === tracks.length) {
      return `${matched} recognized`;
    }
    if (unknownTracks.length > 0) {
      return `${unknownTracks.length} new face${unknownTracks.length === 1 ? "" : "s"}`;
    }
    return `${tracks.length} scanning…`;
  }, [tracks, unknownTracks.length, vision]);

  const handleRecognizeNow = () => {
    if (!vision) return;
    setScanningPulse(true);
    setFeedback(null);
    vision.recheckTracks();
    setTimeout(() => setScanningPulse(false), 700);
  };

  const openEnroll = (trackId: string) => {
    setEnrollingTrackId(trackId);
    setName("");
    setRelationship("Friend");
    setConsent(false);
    setFeedback(null);
  };

  const closeEnroll = () => {
    setEnrollingTrackId(null);
    setName("");
    setConsent(false);
    setFeedback(null);
  };

  const handleSaveNewFace = async () => {
    if (!vision || !enrollingTrackId) return;
    const cleanName = name.trim();
    if (!cleanName) {
      setFeedback({ kind: "error", text: "Enter a name first." });
      return;
    }
    if (!consent) {
      setFeedback({ kind: "error", text: "Please confirm permission to save this face." });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const sample = await vision.capturePersonSample({ trackId: enrollingTrackId });
      if (!sample.ok || !sample.vector) {
        setFeedback({ kind: "error", text: sample.error ?? "Hold face steady and try again." });
        return;
      }
      const saved = await vision.savePersonEnrollment({
        name: cleanName,
        relationship: relationship.trim() || "Friend",
        consentConfirmed: true,
        samples: [
          {
            vector: sample.vector,
            angle: "single",
            qualityScore: sample.qualityScore ?? 0.5,
          },
        ],
      });
      if (!saved.ok) {
        setFeedback({ kind: "error", text: saved.error ?? "Could not save this face." });
        return;
      }
      vision.recheckTracks();
      setFeedback({ kind: "ok", text: `Saved ${cleanName}. Recognizing now.` });
      setEnrollingTrackId(null);
      setName("");
      setConsent(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid="inline-camera-face-panel"
      className={`w-full overflow-hidden rounded-2xl border border-primary/30 bg-card/90 text-left shadow-sm ${
        compact ? "p-2" : "max-w-md p-2.5"
      }`}
    >
      <div
        className={`relative w-full overflow-hidden rounded-xl border border-border/70 bg-black ${
          compact ? "aspect-[4/3]" : "aspect-video"
        }`}
      >
        <video
          ref={videoElRef}
          autoPlay
          playsInline
          muted
          className={`size-full object-cover ${mirrored ? "-scale-x-100" : ""}`}
        />

        {vision && (
          <FaceOverlay
            faces={tracks}
            ownerVerified={vision.ownerVerification.ownerVerified}
            mirrored={mirrored}
            showDebugScore={vision.debugScores}
          />
        )}

        <div className="pointer-events-none absolute inset-x-1.5 top-1.5 flex items-center justify-between gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-md bg-background/85 px-1.5 py-0.5 text-[10px] font-semibold text-foreground backdrop-blur-xs">
            <span className="size-1.5 animate-pulse rounded-full bg-red-500" />
            Live Cam
          </span>
          <span className="inline-flex items-center gap-1 rounded-md bg-background/85 px-1.5 py-0.5 text-[10px] font-medium text-foreground backdrop-blur-xs">
            <ScanFace className="size-3 text-primary" />
            {statusText}
          </span>
        </div>

        <div className="absolute bottom-1.5 right-1.5 flex items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="h-6 rounded-lg bg-background/85 px-2 text-[10px] backdrop-blur-xs"
            onClick={onFlipCamera}
            aria-label="Switch front or back camera"
          >
            <SwitchCamera className="size-3" />
            {facingMode === "user" ? "Front" : "Rear"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="h-6 rounded-lg bg-background/85 px-2 text-[10px] text-destructive backdrop-blur-xs hover:bg-destructive/15"
            onClick={onStopCamera}
          >
            Stop
          </Button>
        </div>
      </div>

      {tracks.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5" data-testid="inline-face-chips">
          {tracks.map((track) => {
            const matched = track.match.state === "HIGH_CONFIDENCE_MATCH";
            const unknown = isUnknownTrack(track);
            return (
              <div
                key={track.trackId}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-medium ${
                  matched
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                    : unknown
                      ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                      : "border-border bg-background/60 text-muted-foreground"
                }`}
              >
                <span className="max-w-36 truncate">
                  {matched
                    ? `${track.match.personName ?? track.label}${track.match.isOwner ? " · Owner" : ""}`
                    : `${track.label} (${track.trackId})`}
                </span>
                {unknown && (
                  <button
                    type="button"
                    className="inline-flex items-center gap-0.5 rounded bg-primary/20 px-1.5 py-0.5 text-[10px] font-semibold text-primary hover:bg-primary/30"
                    onClick={() => openEnroll(track.trackId)}
                  >
                    <UserPlus className="size-2.5" /> Add
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {vision && (unknownTracks.length > 0 || tracks.length > 0) && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 rounded-lg px-2 text-[11px]"
              onClick={handleRecognizeNow}
            >
              <RefreshCw className={`size-3 ${scanningPulse ? "animate-spin" : ""}`} />
              Recognize
            </Button>
            {unknownTracks[0] && !enrollingTrackId && (
              <Button
                type="button"
                size="sm"
                className="h-7 rounded-lg px-2 text-[11px]"
                onClick={() => openEnroll(unknownTracks[0]!.trackId)}
              >
                <UserPlus className="size-3" />
                Add new face
              </Button>
            )}
          </div>
          {ownerProfile && !ownerEditAuthorized && (
            <Link
              to="/vision"
              className="inline-flex items-center gap-1 text-[10px] font-medium text-amber-300 hover:underline"
            >
              <Lock className="size-3" /> Unlock owner
            </Link>
          )}
        </div>
      )}

      {feedback && (
        <p
          className={`mt-1.5 flex items-center gap-1 text-[11px] ${
            feedback.kind === "ok" ? "text-emerald-300" : "text-amber-300"
          }`}
        >
          {feedback.kind === "ok" && <CheckCircle2 className="size-3 shrink-0" />}
          <span>{feedback.text}</span>
        </p>
      )}

      {enrollingTrackId && vision && (
        <div
          data-testid="inline-enroll-form"
          className="mt-2 space-y-2 rounded-xl border border-border bg-background/80 p-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold text-foreground">
              Save new face ({enrollingTrackId})
            </p>
            <button
              type="button"
              className="rounded p-0.5 text-muted-foreground hover:text-foreground"
              aria-label="Close add face form"
              onClick={closeEnroll}
            >
              <X className="size-3.5" />
            </button>
          </div>

          {ownerProfile && !ownerEditAuthorized ? (
            <div className="space-y-2 text-[11px] text-amber-200">
              <p className="flex items-start gap-1.5">
                <Lock className="mt-0.5 size-3.5 shrink-0" />
                <span>
                  Unlock with {ownerProfile.name}&apos;s face first (look at the camera or open
                  Vision settings) to save new people.
                </span>
              </p>
              <Button type="button" size="sm" variant="outline" className="h-7 text-[11px]" asChild>
                <Link to="/vision">Open Face Settings</Link>
              </Button>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-1.5">
                <Input
                  placeholder="Name"
                  aria-label="Person name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="h-8 text-xs"
                />
                <Input
                  placeholder="Relation (Friend)"
                  aria-label="Relationship"
                  value={relationship}
                  onChange={(e) => setRelationship(e.target.value)}
                  className="h-8 text-xs"
                />
              </div>
              <label className="flex items-start gap-1.5 text-[10px] text-muted-foreground">
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                  className="mt-0.5 size-3 accent-primary"
                />
                <span>I confirm permission to save this face on my device.</span>
              </label>
              <div className="flex items-center justify-end gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 text-[11px]"
                  onClick={closeEnroll}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={saving}
                  className="h-7 text-[11px]"
                  onClick={() => void handleSaveNewFace()}
                >
                  {saving ? "Saving…" : "Save face"}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
