//! Embedded BongoCat sprite bytes for the local Browser Source endpoint.
//!
//! The desktop overlay loads these PNGs from `public/` over HTTP, which only
//! works because Vite is serving them. A bundled build has no `dist` on disk and
//! a packed resource directory is one more thing to get wrong at runtime, so the
//! bytes are compiled into the binary instead. They are the same unmodified
//! files: `overlay_sprites::find` is keyed by the path below `overlays/bongocat`.
//!
//! Open-core build: embeds only the Apache-2.0 artwork from ayangweb/BongoCat
//! (see public/overlays/bongocat/NOTICE.md). The Mver character bundles are
//! private to the full build and are not part of the public repository.
//!
//! GENERATED FILE — do not edit by hand. Regenerate with
//! `node tools/build_overlay_sprites.mjs` after changing the artwork or running
//! `tools/build_mver_assets.mjs`. 64 sprites are embedded.

pub struct Sprite {
    /// Path below `public/overlays/bongocat`, using forward slashes.
    pub name: &'static str,
    pub bytes: &'static [u8],
}

pub static SPRITES: &[Sprite] = &[
    Sprite { name: "arrows/DownArrow.png", bytes: include_bytes!("../../../public/overlays/bongocat/arrows/DownArrow.png") },
    Sprite { name: "arrows/LeftArrow.png", bytes: include_bytes!("../../../public/overlays/bongocat/arrows/LeftArrow.png") },
    Sprite { name: "arrows/RightArrow.png", bytes: include_bytes!("../../../public/overlays/bongocat/arrows/RightArrow.png") },
    Sprite { name: "arrows/UpArrow.png", bytes: include_bytes!("../../../public/overlays/bongocat/arrows/UpArrow.png") },
    Sprite { name: "cover-classic.png", bytes: include_bytes!("../../../public/overlays/bongocat/cover-classic.png") },
    Sprite { name: "cover-desk.png", bytes: include_bytes!("../../../public/overlays/bongocat/cover-desk.png") },
    Sprite { name: "keys/AltLeft.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/AltLeft.png") },
    Sprite { name: "keys/AltRight.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/AltRight.png") },
    Sprite { name: "keys/BackQuote.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/BackQuote.png") },
    Sprite { name: "keys/Backspace.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/Backspace.png") },
    Sprite { name: "keys/CapsLock.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/CapsLock.png") },
    Sprite { name: "keys/ControlLeft.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/ControlLeft.png") },
    Sprite { name: "keys/ControlRight.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/ControlRight.png") },
    Sprite { name: "keys/Delete.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/Delete.png") },
    Sprite { name: "keys/Enter.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/Enter.png") },
    Sprite { name: "keys/Escape.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/Escape.png") },
    Sprite { name: "keys/Fn.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/Fn.png") },
    Sprite { name: "keys/KeyA.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyA.png") },
    Sprite { name: "keys/KeyB.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyB.png") },
    Sprite { name: "keys/KeyC.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyC.png") },
    Sprite { name: "keys/KeyD.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyD.png") },
    Sprite { name: "keys/KeyE.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyE.png") },
    Sprite { name: "keys/KeyF.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyF.png") },
    Sprite { name: "keys/KeyG.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyG.png") },
    Sprite { name: "keys/KeyH.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyH.png") },
    Sprite { name: "keys/KeyI.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyI.png") },
    Sprite { name: "keys/KeyJ.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyJ.png") },
    Sprite { name: "keys/KeyK.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyK.png") },
    Sprite { name: "keys/KeyL.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyL.png") },
    Sprite { name: "keys/KeyM.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyM.png") },
    Sprite { name: "keys/KeyN.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyN.png") },
    Sprite { name: "keys/KeyO.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyO.png") },
    Sprite { name: "keys/KeyP.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyP.png") },
    Sprite { name: "keys/KeyQ.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyQ.png") },
    Sprite { name: "keys/KeyR.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyR.png") },
    Sprite { name: "keys/KeyS.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyS.png") },
    Sprite { name: "keys/KeyT.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyT.png") },
    Sprite { name: "keys/KeyU.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyU.png") },
    Sprite { name: "keys/KeyV.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyV.png") },
    Sprite { name: "keys/KeyW.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyW.png") },
    Sprite { name: "keys/KeyX.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyX.png") },
    Sprite { name: "keys/KeyY.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyY.png") },
    Sprite { name: "keys/KeyZ.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/KeyZ.png") },
    Sprite { name: "keys/Meta.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/Meta.png") },
    Sprite { name: "keys/Num0.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/Num0.png") },
    Sprite { name: "keys/Num1.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/Num1.png") },
    Sprite { name: "keys/Num2.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/Num2.png") },
    Sprite { name: "keys/Num3.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/Num3.png") },
    Sprite { name: "keys/Num4.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/Num4.png") },
    Sprite { name: "keys/Num5.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/Num5.png") },
    Sprite { name: "keys/Num6.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/Num6.png") },
    Sprite { name: "keys/Num7.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/Num7.png") },
    Sprite { name: "keys/Num8.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/Num8.png") },
    Sprite { name: "keys/Num9.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/Num9.png") },
    Sprite { name: "keys/ShiftLeft.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/ShiftLeft.png") },
    Sprite { name: "keys/ShiftRight.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/ShiftRight.png") },
    Sprite { name: "keys/Slash.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/Slash.png") },
    Sprite { name: "keys/Space.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/Space.png") },
    Sprite { name: "keys/Tab.png", bytes: include_bytes!("../../../public/overlays/bongocat/keys/Tab.png") },
    Sprite { name: "paw/classic-base.png", bytes: include_bytes!("../../../public/overlays/bongocat/paw/classic-base.png") },
    Sprite { name: "paw/classic-paws-right.png", bytes: include_bytes!("../../../public/overlays/bongocat/paw/classic-paws-right.png") },
    Sprite { name: "paw/desk-base.png", bytes: include_bytes!("../../../public/overlays/bongocat/paw/desk-base.png") },
    Sprite { name: "paw/desk-paws-left.png", bytes: include_bytes!("../../../public/overlays/bongocat/paw/desk-paws-left.png") },
    Sprite { name: "paw/desk-paws-right.png", bytes: include_bytes!("../../../public/overlays/bongocat/paw/desk-paws-right.png") },
];

/// The sprite bytes for a request path, or `None` when the name is unknown.
///
/// Matching is an exact lookup in the table above, so a caller can never reach a
/// file outside the vendored artwork with `..` or an absolute path.
pub fn find(name: &str) -> Option<&'static [u8]> {
    SPRITES.iter().find(|sprite| sprite.name == name).map(|sprite| sprite.bytes)
}

pub fn names() -> Vec<&'static str> {
    SPRITES.iter().map(|sprite| sprite.name).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_sprite_is_a_png_and_no_name_is_duplicated() {
        let mut seen = std::collections::HashSet::new();
        for sprite in SPRITES {
            assert!(seen.insert(sprite.name), "duplicate sprite {}", sprite.name);
            assert!(
                sprite.bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]),
                "{} is not a PNG",
                sprite.name
            );
            assert!(!sprite.bytes.is_empty());
        }
    }

    #[test]
    fn the_two_covers_and_a_sample_key_are_present() {
        assert!(find("cover-classic.png").is_some());
        assert!(find("cover-desk.png").is_some());
        assert!(find("keys/KeyA.png").is_some());
        assert!(find("keys/Space.png").is_some());
        assert!(find("arrows/UpArrow.png").is_some());
    }

    #[test]
    fn the_private_mver_bundles_are_absent() {
        assert!(find("mver/scene.png").is_none());
        assert!(find("umeru/scene.png").is_none());
    }
        #[test]
    fn an_unknown_or_traversal_name_finds_nothing() {
        assert!(find("../secret.png").is_none());
        assert!(find("keys/../../cover.png").is_none());
        assert!(find("").is_none());
        assert!(find("keys/KeyZz.png").is_none());
    }
}
