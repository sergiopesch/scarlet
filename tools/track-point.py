#!/usr/bin/env python3
"""Measure one or two local image patches and emit camera keys for graphic_render's scene."""
import argparse
import itertools
import json
import math
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view


def pictures(stream):
    # FFmpeg's binary PGM encoder writes one three-line header per frame.
    while magic := stream.readline():
        if magic != b"P5\n":
            raise ValueError("unexpected frame header")
        w, h = map(int, stream.readline().split())
        if stream.readline().strip() != b"255":
            raise ValueError("expected 8-bit greyscale frames")
        pixels = stream.read(w * h)
        if len(pixels) != w * h:
            raise ValueError("incomplete frame")
        yield np.frombuffer(pixels, dtype=np.uint8).reshape(h, w)


def measure(frames, point, rate, radius, search, threshold):
    for i, pixels in enumerate(frames):
        h, w = pixels.shape
        if i == 0:
            x, y = round(point[0] * w), round(point[1] * h)
            if not (radius <= x < w-radius and radius <= y < h-radius):
                raise ValueError("pick a point at least one patch radius inside the frame")
            patch = pixels[y-radius:y+radius+1, x-radius:x+radius+1].astype(np.float32)
            patch -= patch.mean()
            norm = float(np.linalg.norm(patch))
            if norm / math.sqrt(patch.size) < 4:
                raise ValueError("the reference patch has too little texture")
        else:
            left, right = max(radius, x-search), min(w-radius-1, x+search)
            top, bottom = max(radius, y-search), min(h-radius-1, y+search)
            region = pixels[top-radius:bottom+radius+1, left-radius:right+radius+1]
            areas = sliding_window_view(region, patch.shape).astype(np.float32)
            areas -= areas.mean(axis=(2, 3), keepdims=True)
            denom = np.sqrt((areas * areas).sum(axis=(2, 3))) * norm
            scores = (areas * patch).sum(axis=(2, 3)) / np.maximum(denom, 1e-6)
            row, col = np.unravel_index(np.argmax(scores), scores.shape)
            peak = float(scores[row, col])
            scores[max(0,row-2):row+3, max(0,col-2):col+3] = -1
            if peak < threshold or peak - float(scores.max()) < 0.035:
                raise ValueError(f"lost or ambiguous point at {i/rate:.3f}s; shorten the shot or pick a clearer landmark")
            x, y = left + int(col), top + int(row)
        yield {"t": round(i/rate, 6), "x": round(x/w, 7), "y": round(y/h, 7)}


def camera_keys(frames, first, second, rate, radius, search, threshold):
    points = [first] if second is None else [first, second]
    streams = itertools.tee(frames, len(points))
    tracks = [measure(stream, p, rate, radius, search, threshold) for stream, p in zip(streams, points)]
    keys = []
    for matched in zip(*tracks, strict=True):
        key = matched[0]
        if second is not None:
            other = matched[1]
            if math.hypot(key["x"]-other["x"], key["y"]-other["y"]) < 0.001:
                raise ValueError("choose two distinct landmarks")
            key["second"] = [other["x"], other["y"]]
        keys.append(key)
    if len(keys) < 2:
        raise ValueError("the selected shot contains fewer than two samples")
    return keys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("footage", type=Path)
    parser.add_argument("--point", required=True, type=float, nargs=2, metavar=("X", "Y"), help="frame fractions at the first sample")
    parser.add_argument("--second-point", type=float, nargs=2, metavar=("X", "Y"), help="optional second landmark for zoom and roll")
    parser.add_argument("--start", default=0, type=float, help="source seconds")
    parser.add_argument("--duration", required=True, type=float, help="shot length in seconds")
    parser.add_argument("--fps", default=12, type=float, help="tracking samples per second")
    parser.add_argument("--analysis-width", default=480, type=int)
    parser.add_argument("--patch-radius", default=7, type=int, help="analysis pixels")
    parser.add_argument("--search-radius", default=14, type=int, help="maximum displacement per sample, in analysis pixels")
    parser.add_argument("--min-score", default=0.8, type=float)
    a = parser.parse_args()
    if not a.footage.is_file():
        parser.error("choose a local video file")
    if not (0 <= a.start < math.inf and 0 < a.duration <= 600 and 0 < a.fps <= 120
            and a.duration*a.fps <= 2000 and all(0 <= p <= 1 for p in [*a.point, *(a.second_point or [])])
            and 64 <= a.analysis_width <= 1920 and 2 <= a.patch_radius <= 16
            and 1 <= a.search_radius <= 32 and 0 < a.min_score <= 1):
        parser.error("check the time, point and analysis settings (at most 2000 samples per shot)")
    # Trim before resampling so neighbouring shots do not contribute to the last sample.
    filters = f"trim=duration={a.duration},setpts=PTS-STARTPTS,fps={a.fps}:round=near,scale={a.analysis_width}:-2"
    cmd = [os.environ.get("FFMPEG_PATH") or "ffmpeg", "-nostdin", "-v", "error", "-ss", str(a.start), "-i", str(a.footage.resolve()),
           "-map", "0:v:0", "-vf", filters, "-c:v", "pgm", "-f", "image2pipe", "pipe:1"]
    with subprocess.Popen(cmd, stdout=subprocess.PIPE) as child:
        try:
            keys = camera_keys(pictures(child.stdout), a.point, a.second_point, a.fps, a.patch_radius, a.search_radius, a.min_score)
        finally:
            child.stdout.close()
            if sys.exc_info()[0] is not None:
                child.terminate()
        if child.wait():
            raise ValueError("FFmpeg could not decode the shot")
    print(json.dumps({"track": keys}, separators=(",", ":")))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as error:
        sys.exit(str(error))
