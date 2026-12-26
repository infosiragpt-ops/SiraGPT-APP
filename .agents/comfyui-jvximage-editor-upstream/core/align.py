import math

import cv2
import numpy as np
from PIL import Image


def align_and_preserve_unmasked_edit(
    orig_pil: Image.Image,
    gen_pil: Image.Image,
    raw_edit_mask_np: np.ndarray,
    feather_px: int = 8,
) -> Image.Image:
    """Zero Pixel-Shift Engine for localized BBox/Text edits:
    1) Sub-pixel ECC registration (Affine -> Translation) on the unmasked background only.
    2) Perimeter color/exposure bias matching around the edit region.
    3) 100% bit-exact unmasked pixel preservation with tight adaptive feathering."""
    if orig_pil is None or gen_pil is None or raw_edit_mask_np is None:
        return gen_pil

    gen_rgb = gen_pil.convert("RGB")
    gw, gh = gen_rgb.size
    orig_rgb = orig_pil.convert("RGB")
    if orig_rgb.size != (gw, gh):
        orig_rgb = orig_rgb.resize((gw, gh), Image.Resampling.LANCZOS)

    mask = raw_edit_mask_np.astype(np.float32)
    if mask.shape != (gh, gw):
        mask = cv2.resize(mask, (gw, gh), interpolation=cv2.INTER_LINEAR)
    mask = np.clip(mask, 0.0, 1.0)
    if float(mask.max()) <= 0.01:
        return orig_rgb
    if float(mask.min()) >= 0.99:
        return gen_rgb

    orig_f = np.asarray(orig_rgb, dtype=np.float32)
    gen_f = np.asarray(gen_rgb, dtype=np.float32)

    # 1) Sub-pixel ECC on unmasked region
    k_excl = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11))
    unmasked_bin = cv2.dilate((mask > 0.05).astype(np.uint8), k_excl, iterations=1) == 0
    if float(unmasked_bin.mean()) >= 0.12 and min(gw, gh) >= 48:
        try:
            scale_ecc = min(1.0, 512.0 / float(max(gw, gh)))
            ew = max(48, int(round(gw * scale_ecc)))
            eh = max(48, int(round(gh * scale_ecc)))
            sx = float(ew) / float(gw)
            sy = float(eh) / float(gh)

            orig_g = cv2.cvtColor(np.asarray(orig_rgb, dtype=np.uint8), cv2.COLOR_RGB2GRAY)
            gen_g = cv2.cvtColor(np.asarray(gen_rgb, dtype=np.uint8), cv2.COLOR_RGB2GRAY)
            if ew != gw or eh != gh:
                orig_s = cv2.resize(orig_g, (ew, eh), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
                gen_s = cv2.resize(gen_g, (ew, eh), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
                umask_s = (
                    cv2.resize(unmasked_bin.astype(np.uint8) * 255, (ew, eh), interpolation=cv2.INTER_NEAREST) > 127
                ).astype(np.uint8) * 255
            else:
                orig_s = orig_g.astype(np.float32) / 255.0
                gen_s = gen_g.astype(np.float32) / 255.0
                umask_s = unmasked_bin.astype(np.uint8) * 255

            if int((umask_s > 0).sum()) >= 128:
                criteria = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 70, 1e-4)
                max_shift_s = max(10.0, min(ew, eh) * 0.06)
                warp_mat = None
                try:
                    w_aff = np.eye(2, 3, dtype=np.float32)
                    cv2.findTransformECC(
                        orig_s, gen_s, w_aff, cv2.MOTION_AFFINE, criteria, inputMask=umask_s, gaussFiltSize=5
                    )
                    _, svals, _ = np.linalg.svd(w_aff[:, :2])
                    if (
                        0.94 <= float(svals.min()) and float(svals.max()) <= 1.06
                        and abs(float(w_aff[0, 2])) <= max_shift_s
                        and abs(float(w_aff[1, 2])) <= max_shift_s
                        and abs(float(w_aff[1, 0])) <= 0.03
                    ):
                        warp_mat = w_aff
                except Exception:
                    warp_mat = None

                if warp_mat is None:
                    try:
                        w_tr = np.eye(2, 3, dtype=np.float32)
                        cv2.findTransformECC(
                            orig_s, gen_s, w_tr, cv2.MOTION_TRANSLATION, criteria, inputMask=umask_s, gaussFiltSize=5
                        )
                        if abs(float(w_tr[0, 2])) <= max_shift_s and abs(float(w_tr[1, 2])) <= max_shift_s:
                            warp_mat = w_tr
                    except Exception:
                        warp_mat = None

                if warp_mat is not None:
                    w_full = warp_mat.copy().astype(np.float32)
                    w_full[0, 1] = warp_mat[0, 1] * (sy / sx)
                    w_full[1, 0] = warp_mat[1, 0] * (sx / sy)
                    w_full[0, 2] = warp_mat[0, 2] / sx
                    w_full[1, 2] = warp_mat[1, 2] / sy
                    cand = cv2.warpAffine(
                        gen_f,
                        w_full,
                        (gw, gh),
                        flags=cv2.INTER_CUBIC | cv2.WARP_INVERSE_MAP,
                        borderMode=cv2.BORDER_REPLICATE,
                    )
                    mae_before = float(np.mean(np.abs(gen_f[unmasked_bin] - orig_f[unmasked_bin])))
                    mae_after = float(np.mean(np.abs(cand[unmasked_bin] - orig_f[unmasked_bin])))
                    if mae_after < mae_before - 0.05:
                        gen_f = cand
                        print(
                            f"[ComfyUI-jvXimage-editor] BBox ECC aligned: "
                            f"shift=({w_full[0,2]:+.2f}px, {w_full[1,2]:+.2f}px), MAE {mae_before:.2f} -> {mae_after:.2f}"
                        )
        except Exception as e:
            print(f"[ComfyUI-jvXimage-editor] BBox ECC alignment skipped: {e}")

    # 2) Build adaptive feathered alpha mask (strictly inside/at BBox border)
    core = (mask > 0.5).astype(np.float32)
    ys_c, xs_c = np.where(core > 0.5)
    if len(ys_c):
        mh = int(ys_c.max() - ys_c.min() + 1)
        mw = int(xs_c.max() - xs_c.min() + 1)
        eff_feath = max(2, min(int(feather_px or 8), max(3, int(round(min(mw, mh) * 0.05)))))
    else:
        eff_feath = max(2, int(feather_px or 8))

    if eff_feath > 0:
        dil_px = max(1, min(3, eff_feath // 2))
        k_dil = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (dil_px * 2 + 1, dil_px * 2 + 1))
        core_dil = cv2.dilate(core, k_dil, iterations=1)
        k_blur = max(5, (eff_feath * 2) | 1)
        if k_blur % 2 == 0:
            k_blur += 1
        alpha = cv2.GaussianBlur(core_dil, (k_blur, k_blur), 0, borderType=cv2.BORDER_REPLICATE)
        alpha = np.maximum(alpha, core)
    else:
        core_dil = core
        alpha = core

    # 3) Perimeter color/exposure bias matching around the edit border
    ring_w = max(8, min(20, eff_feath + 6))
    k_ring = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (ring_w * 2 + 1, ring_w * 2 + 1))
    outer_ring = (cv2.dilate(core_dil, k_ring, iterations=1) > 0.5) & (alpha < 0.02)
    if int(outer_ring.sum()) >= 32:
        diff_med = np.median(orig_f[outer_ring] - gen_f[outer_ring], axis=0)
        shift = np.clip(diff_med, -10.0, 10.0).reshape(1, 1, 3)
        gen_f = np.clip(gen_f + shift, 0.0, 255.0)

    alpha = np.where(alpha < 0.004, 0.0, np.clip(alpha, 0.0, 1.0))[:, :, None]
    out = np.clip(np.round(gen_f * alpha + orig_f * (1.0 - alpha)), 0, 255).astype(np.uint8)
    return Image.fromarray(out, mode="RGB")


def _sobel_edge_map(gray_f32: np.ndarray) -> np.ndarray:
    gx = cv2.Sobel(gray_f32, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray_f32, cv2.CV_32F, 0, 1, ksize=3)
    mag = cv2.magnitude(gx, gy)
    p95 = float(np.percentile(mag, 95))
    if p95 > 1e-5:
        mag = np.clip(mag / p95, 0.0, 1.0)
    return cv2.GaussianBlur(mag, (5, 5), 0)


def align_global_edit_pixel_shift(
    orig_pil: Image.Image,
    gen_pil: Image.Image,
    translation_only: bool = False,
) -> Image.Image:
    """2-stage global pixel-shift alignment on illumination-invariant Sobel edge maps:
    Stage 1: Homography ECC (with Translation fallback)
    Stage 2: Diffeomorphic smooth macro optical flow (det(J) >= 0.65)
    Combined into a single full-resolution bicubic remap."""
    if orig_pil is None or gen_pil is None:
        return gen_pil

    gen_rgb = gen_pil.convert("RGB")
    gw, gh = gen_rgb.size
    if min(gw, gh) < 64:
        return gen_rgb
    orig_rgb = orig_pil.convert("RGB")
    if orig_rgb.size != (gw, gh):
        orig_rgb = orig_rgb.resize((gw, gh), Image.Resampling.LANCZOS)

    try:
        scale = min(1.0, 512.0 / float(max(gw, gh)))
        ew = max(64, int(round(gw * scale)))
        eh = max(64, int(round(gh * scale)))

        orig_g = cv2.resize(
            cv2.cvtColor(np.asarray(orig_rgb, dtype=np.uint8), cv2.COLOR_RGB2GRAY),
            (ew, eh),
            interpolation=cv2.INTER_AREA,
        ).astype(np.float32) / 255.0
        gen_g = cv2.resize(
            cv2.cvtColor(np.asarray(gen_rgb, dtype=np.uint8), cv2.COLOR_RGB2GRAY),
            (ew, eh),
            interpolation=cv2.INTER_AREA,
        ).astype(np.float32) / 255.0

        edge_o = _sobel_edge_map(orig_g)
        edge_g = _sobel_edge_map(gen_g)
        low_res_mode = bool(translation_only) or (min(gw, gh) < 360)
        base_corr = float(np.corrcoef(edge_o.ravel(), edge_g.ravel())[0, 1]) if edge_o.std() > 1e-4 and edge_g.std() > 1e-4 else 0.0
        min_base_corr = 0.40 if low_res_mode else 0.25
        if not math.isfinite(base_corr) or base_corr < min_base_corr:
            return gen_rgb

        # Stage 1: Homography ECC (full-res) or conservative Translation-only ECC (Draft / low-res)
        criteria = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 60, 1e-4)
        max_shift_s = min(6.0, max(2.0, min(ew, eh) * 0.025)) if low_res_mode else max(8.0, min(ew, eh) * 0.05)
        H_small = np.eye(3, dtype=np.float32)
        used_h = False
        if not low_res_mode:
            try:
                h_cand = np.eye(3, dtype=np.float32)
                cv2.findTransformECC(edge_o, edge_g, h_cand, cv2.MOTION_HOMOGRAPHY, criteria, gaussFiltSize=5)
                # Check corners don't drift excessively
                corners = np.array([[0, 0], [ew - 1, 0], [ew - 1, eh - 1], [0, eh - 1]], dtype=np.float32).reshape(-1, 1, 2)
                warped_c = cv2.perspectiveTransform(corners, np.linalg.inv(h_cand))
                max_disp = float(np.max(np.linalg.norm(warped_c - corners, axis=2)))
                if max_disp <= max_shift_s * 1.4:
                    H_small = h_cand
                    used_h = True
            except Exception:
                used_h = False

        if not used_h:
            try:
                w_tr = np.eye(2, 3, dtype=np.float32)
                cv2.findTransformECC(edge_o, edge_g, w_tr, cv2.MOTION_TRANSLATION, criteria, gaussFiltSize=5)
                if abs(float(w_tr[0, 2])) <= max_shift_s and abs(float(w_tr[1, 2])) <= max_shift_s:
                    H_small[:2, :] = w_tr
                    used_h = True
            except Exception:
                used_h = False

        edge_g_h = cv2.warpPerspective(
            edge_g,
            H_small,
            (ew, eh),
            flags=cv2.INTER_CUBIC | cv2.WARP_INVERSE_MAP,
            borderMode=cv2.BORDER_REPLICATE,
        ) if used_h else edge_g

        # Stage 2: Diffeomorphic smooth macro optical flow on edge maps (disabled in Draft/low-res to avoid scenery-change warp!)
        flow_x = np.zeros((eh, ew), dtype=np.float32)
        flow_y = np.zeros((eh, ew), dtype=np.float32)
        if not low_res_mode:
            try:
                eo_u8 = np.clip(edge_o * 255.0, 0, 255).astype(np.uint8)
                eg_u8 = np.clip(edge_g_h * 255.0, 0, 255).astype(np.uint8)
                raw_flow = cv2.calcOpticalFlowFarneback(
                    eo_u8, eg_u8, None, 0.5, 3, 25, 3, 7, 1.5, 0
                )
                sig = max(7.0, min(ew, eh) * 0.045)
                fx = cv2.GaussianBlur(raw_flow[:, :, 0], (0, 0), sig, borderType=cv2.BORDER_REPLICATE)
                fy = cv2.GaussianBlur(raw_flow[:, :, 1], (0, 0), sig, borderType=cv2.BORDER_REPLICATE)
                max_fl = max(4.0, min(ew, eh) * 0.025)
                fx = np.clip(fx, -max_fl, max_fl)
                fy = np.clip(fy, -max_fl, max_fl)

                # Enforce diffeomorphic Jacobian determinant >= 0.65
                du_dx = np.gradient(fx, axis=1)
                du_dy = np.gradient(fx, axis=0)
                dv_dx = np.gradient(fy, axis=1)
                dv_dy = np.gradient(fy, axis=0)
                det_j = (1.0 + du_dx) * (1.0 + dv_dy) - du_dy * dv_dx
                min_det = float(np.min(det_j))
                if min_det >= 0.65:
                    flow_x, flow_y = fx, fy
                elif min_det < 0.65:
                    for damp in (0.6, 0.35, 0.15):
                        fx_d, fy_d = fx * damp, fy * damp
                        dj = (1.0 + du_dx * damp) * (1.0 + dv_dy * damp) - (du_dy * damp) * (dv_dx * damp)
                        if float(np.min(dj)) >= 0.65:
                            flow_x, flow_y = fx_d, fy_d
                            break
            except Exception:
                pass

        # Compose single full-resolution remap grid: H_small(x + flow(x))
        grid_x, grid_y = np.meshgrid(
            np.arange(ew, dtype=np.float32),
            np.arange(eh, dtype=np.float32),
        )
        qx = grid_x + flow_x
        qy = grid_y + flow_y
        denom = H_small[2, 0] * qx + H_small[2, 1] * qy + H_small[2, 2]
        denom = np.where(np.abs(denom) < 1e-6, 1e-6, denom)
        mx_s = (H_small[0, 0] * qx + H_small[0, 1] * qy + H_small[0, 2]) / denom
        my_s = (H_small[1, 0] * qx + H_small[1, 1] * qy + H_small[1, 2]) / denom

        # Verify edge correlation actually improved
        warped_edge = cv2.remap(edge_g, mx_s, my_s, cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
        new_corr = float(np.corrcoef(edge_o.ravel(), warped_edge.ravel())[0, 1]) if warped_edge.std() > 1e-4 else base_corr
        min_gain = 0.015 if low_res_mode else 0.005
        if not math.isfinite(new_corr) or new_corr <= base_corr + min_gain:
            return gen_rgb

        # Upsample displacement field to full resolution and remap ONCE
        dx_s = (mx_s - grid_x) * (float(gw) / float(ew))
        dy_s = (my_s - grid_y) * (float(gh) / float(eh))
        dx_full = cv2.resize(dx_s, (gw, gh), interpolation=cv2.INTER_CUBIC)
        dy_full = cv2.resize(dy_s, (gw, gh), interpolation=cv2.INTER_CUBIC)
        full_x, full_y = np.meshgrid(
            np.arange(gw, dtype=np.float32),
            np.arange(gh, dtype=np.float32),
        )
        map_x = (full_x + dx_full).astype(np.float32)
        map_y = (full_y + dy_full).astype(np.float32)

        gen_u8 = np.asarray(gen_rgb, dtype=np.uint8)
        remapped = cv2.remap(gen_u8, map_x, map_y, cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
        print(
            f"[ComfyUI-jvXimage-editor] Global pixel-shift aligned: "
            f"edge corr {base_corr:.4f} -> {new_corr:.4f}"
        )
        return Image.fromarray(remapped, mode="RGB")
    except Exception as e:
        print(f"[ComfyUI-jvXimage-editor] Global alignment skipped: {e}")
        return gen_rgb
