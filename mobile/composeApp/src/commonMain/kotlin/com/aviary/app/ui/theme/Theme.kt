// Aviary's design tokens in Compose (DESIGN.md / src/tokens.css): graphite surfaces, sunset coral for
// the default accent and unread marks, fixed status hues (mint thinking/presence, cyan working, amber
// waiting, rose danger) and a magenta private tint. Neutral surfaces are the measured web palette;
// accent/status colours are generated from OKLCH so a chosen hue stays legible.

package com.aviary.app.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import com.aviary.app.resources.Res
import com.aviary.app.resources.geist_mono
import com.aviary.app.resources.inter
import org.jetbrains.compose.resources.Font
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin

data class AviaryColors(
    val dark: Boolean,
    val surface0: Color,
    val surface1: Color,
    val surface2: Color,
    val border: Color,
    val borderStrong: Color,
    val text: Color,
    val textMuted: Color,
    val textFaint: Color,
    val accent: Color,
    val accentInk: Color,
    val textThinking: Color,
    val textNew: Color,
    val newDot: Color,
    val unreadText: Color,
    val unreadDot: Color,
    val textWorking: Color,
    val textLane: Color,
    val privateTint: Color,
    val warn: Color,
    val danger: Color,
    val fillHover: Color,
    val fillSelected: Color,
    val bubbleUser: Color,
    val scrim: Color,
    val tintAccent: Color,
    val tintDanger: Color,
    val tintWarn: Color,
    val tintWorking: Color,
    val tintNew: Color,
    val tintUnread: Color,
)

fun oklchToColor(lightness: Double, chroma: Double, hueDegrees: Double): Color {
    val h = hueDegrees * kotlin.math.PI / 180.0
    val a = chroma * cos(h)
    val b = chroma * sin(h)
    val l_ = lightness + 0.3963377774 * a + 0.2158037573 * b
    val m_ = lightness - 0.1055613458 * a - 0.0638541728 * b
    val s_ = lightness - 0.0894841775 * a - 1.2914855480 * b
    val l = l_ * l_ * l_
    val m = m_ * m_ * m_
    val s = s_ * s_ * s_
    val r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
    val g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
    val bl = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    fun gamma(v: Double): Float {
        val clamped = v.coerceIn(0.0, 1.0)
        val encoded = if (clamped <= 0.0031308) 12.92 * clamped else 1.055 * clamped.pow(1.0 / 2.4) - 0.055
        return encoded.coerceIn(0.0, 1.0).toFloat()
    }
    return Color(gamma(r), gamma(g), gamma(bl), 1f)
}

private const val SUNSET_HUE = 44.0

fun aviaryColors(dark: Boolean, accentHue: Int? = null): AviaryColors {
    val hue = (accentHue ?: SUNSET_HUE.toInt()).mod(360).toDouble()
    return if (dark) {
        val surface0 = Color(0xFF161616)
        val surface1 = Color(0xFF202020)
        val surface2 = Color(0xFF2B2B2B)
        val text = Color(0xFFF5F5F5)
        val muted = Color(0xFFC9C9C9)
        val accent = oklchToColor(0.86, 0.12, hue)
        val thinking = oklchToColor(0.86, 0.10, 165.0)
        val newDot = oklchToColor(0.86, 0.12, 165.0)
        val unreadDot = oklchToColor(0.86, 0.12, SUNSET_HUE)
        val unreadText = oklchToColor(0.86, 0.10, SUNSET_HUE)
        val working = Color(0xFF89CFE4)
        val privateTint = oklchToColor(0.78, 0.17, 315.0)
        val warn = Color(0xFFFF9A52)
        val danger = Color(0xFFFF9494)
        AviaryColors(
            dark = true,
            surface0 = surface0,
            surface1 = surface1,
            surface2 = surface2,
            border = text.copy(alpha = 0.04f),
            borderStrong = text.copy(alpha = 0.08f),
            text = text,
            textMuted = muted,
            textFaint = Color(0xFFB1B1B1),
            accent = accent,
            accentInk = oklchToColor(0.22, 0.05, hue),
            textThinking = thinking,
            textNew = thinking,
            newDot = newDot,
            unreadText = unreadText,
            unreadDot = unreadDot,
            textWorking = working,
            textLane = Color(0xFF8AB4F8),
            privateTint = privateTint,
            warn = warn,
            danger = danger,
            fillHover = text.copy(alpha = 0.05f),
            fillSelected = text.copy(alpha = 0.10f),
            bubbleUser = text.copy(alpha = 0.04f),
            scrim = Color(0x85000000),
            tintAccent = mix(surface1, accent, 0.10f),
            tintDanger = mix(surface1, danger, 0.12f),
            tintWarn = mix(surface1, warn, 0.12f),
            tintWorking = mix(surface1, working, 0.12f),
            tintNew = mix(surface1, newDot, 0.10f),
            tintUnread = mix(surface1, unreadDot, 0.10f),
        )
    } else {
        val surface0 = Color(0xFFF8F8F8)
        val surface1 = Color(0xFFFFFFFF)
        val surface2 = Color(0xFFEDEDED)
        val text = Color(0xFF171717)
        val muted = Color(0xFF3A3A3A)
        val accent = oklchToColor(0.52, 0.12, hue)
        val thinking = oklchToColor(0.42, 0.11, 165.0)
        val newDot = oklchToColor(0.52, 0.12, 165.0)
        val unreadDot = oklchToColor(0.52, 0.12, SUNSET_HUE)
        val unreadText = oklchToColor(0.42, 0.11, SUNSET_HUE)
        val working = Color(0xFF14657B)
        val privateTint = oklchToColor(0.50, 0.19, 315.0)
        val warn = Color(0xFF7A4E00)
        val danger = Color(0xFFA51D16)
        AviaryColors(
            dark = false,
            surface0 = surface0,
            surface1 = surface1,
            surface2 = surface2,
            border = text.copy(alpha = 0.04f),
            borderStrong = text.copy(alpha = 0.08f),
            text = text,
            textMuted = muted,
            textFaint = Color(0xFF595959),
            accent = accent,
            accentInk = oklchToColor(0.98, 0.01, hue),
            textThinking = thinking,
            textNew = thinking,
            newDot = newDot,
            unreadText = unreadText,
            unreadDot = unreadDot,
            textWorking = working,
            textLane = Color(0xFF1A56B0),
            privateTint = privateTint,
            warn = warn,
            danger = danger,
            fillHover = text.copy(alpha = 0.05f),
            fillSelected = text.copy(alpha = 0.10f),
            bubbleUser = text.copy(alpha = 0.03f),
            scrim = Color(0x57141618),
            tintAccent = mix(surface1, accent, 0.10f),
            tintDanger = mix(surface1, danger, 0.12f),
            tintWarn = mix(surface1, warn, 0.12f),
            tintWorking = mix(surface1, working, 0.12f),
            tintNew = mix(surface1, newDot, 0.10f),
            tintUnread = mix(surface1, unreadDot, 0.10f),
        )
    }
}

// Mix two colours in sRGB for the 10-12% semantic tints.
private fun mix(a: Color, b: Color, t: Float): Color = Color(
    red = a.red + (b.red - a.red) * t,
    green = a.green + (b.green - a.green) * t,
    blue = a.blue + (b.blue - a.blue) * t,
    alpha = 1f,
)

/** The agent/session colour for transcript text: a hue tints it, no hue keeps the app's neutral text. */
fun AviaryColors.chatText(hue: Int?): Color {
    if (hue == null) return text
    return oklchToColor(if (dark) 0.86 else 0.42, if (dark) 0.10 else 0.11, hue.mod(360).toDouble())
}

fun AviaryColors.iconForHue(hue: Int?): Color {
    if (hue == null) return textMuted
    return oklchToColor(if (dark) 0.84 else 0.46, if (dark) 0.11 else 0.12, hue.mod(360).toDouble())
}

fun avatarBackground(hue: Int, dark: Boolean): Color =
    oklchToColor(if (dark) 0.30 else 0.88, 0.08, hue.mod(360).toDouble())

fun avatarForeground(hue: Int, dark: Boolean): Color =
    oklchToColor(if (dark) 0.93 else 0.26, 0.05, hue.mod(360).toDouble())

data class AviaryTypography(
    val display: TextStyle,
    val title: TextStyle,
    val heading: TextStyle,
    val body: TextStyle,
    val bodyLarge: TextStyle,
    val secondary: TextStyle,
    val meta: TextStyle,
    val label: TextStyle,
    val mono: TextStyle,
    val monoSmall: TextStyle,
)

fun typeScaleFactor(scale: String?): Float = when (scale) {
    "sm" -> 0.92f
    "lg" -> 1.12f
    else -> 1f
}

@OptIn(org.jetbrains.compose.resources.ExperimentalResourceApi::class)
@Composable
fun aviaryTypography(scaleFactor: Float): AviaryTypography {
    val inter = FontFamily(
        Font(Res.font.inter, FontWeight.Normal, androidx.compose.ui.text.font.FontStyle.Normal),
        Font(Res.font.inter, FontWeight.Medium, androidx.compose.ui.text.font.FontStyle.Normal),
        Font(Res.font.inter, FontWeight.SemiBold, androidx.compose.ui.text.font.FontStyle.Normal),
        Font(Res.font.inter, FontWeight.Bold, androidx.compose.ui.text.font.FontStyle.Normal),
    )
    val mono = FontFamily(
        Font(Res.font.geist_mono, FontWeight.Normal, androidx.compose.ui.text.font.FontStyle.Normal),
        Font(Res.font.geist_mono, FontWeight.Medium, androidx.compose.ui.text.font.FontStyle.Normal),
        Font(Res.font.geist_mono, FontWeight.SemiBold, androidx.compose.ui.text.font.FontStyle.Normal),
    )
    fun px(base: Int) = (base * scaleFactor).sp
    return AviaryTypography(
        display = TextStyle(fontFamily = inter, fontSize = px(26), lineHeight = px(32), fontWeight = FontWeight.SemiBold, letterSpacing = (-0.5).sp),
        title = TextStyle(fontFamily = inter, fontSize = px(18), lineHeight = px(24), fontWeight = FontWeight.SemiBold, letterSpacing = (-0.2).sp),
        heading = TextStyle(fontFamily = inter, fontSize = px(16), lineHeight = px(22), fontWeight = FontWeight.SemiBold, letterSpacing = (-0.15).sp),
        body = TextStyle(fontFamily = inter, fontSize = px(14), lineHeight = px(21), fontWeight = FontWeight.Normal, letterSpacing = (-0.08).sp),
        bodyLarge = TextStyle(fontFamily = inter, fontSize = px(16), lineHeight = px(24), fontWeight = FontWeight.Normal, letterSpacing = (-0.1).sp),
        secondary = TextStyle(fontFamily = inter, fontSize = px(13), lineHeight = px(19), fontWeight = FontWeight.Normal, letterSpacing = (-0.05).sp),
        meta = TextStyle(fontFamily = inter, fontSize = px(12), lineHeight = px(17), fontWeight = FontWeight.Normal),
        label = TextStyle(fontFamily = inter, fontSize = px(13), lineHeight = px(18), fontWeight = FontWeight.Medium),
        mono = TextStyle(fontFamily = mono, fontSize = px(13), lineHeight = px(20), fontWeight = FontWeight.Normal),
        monoSmall = TextStyle(fontFamily = mono, fontSize = px(12), lineHeight = px(17), fontWeight = FontWeight.Normal),
    )
}

val LocalAviaryColors = compositionLocalOf<AviaryColors> { error("AviaryTheme missing") }
val LocalAviaryTypography = compositionLocalOf<AviaryTypography> { error("AviaryTypography missing") }

@Composable
fun AviaryTheme(
    scheme: String? = null,
    accentHue: Int? = null,
    typeScale: String? = null,
    content: @Composable () -> Unit,
) {
    val dark = when (scheme) {
        "dark" -> true
        "light" -> false
        else -> isSystemInDarkTheme()
    }
    val colors = remember(dark, accentHue) { aviaryColors(dark, accentHue) }
    val typography = aviaryTypography(typeScaleFactor(typeScale))
    val materialTypography = Typography(
        bodyLarge = typography.body,
        bodyMedium = typography.body,
        bodySmall = typography.secondary,
        titleLarge = typography.title,
        titleMedium = typography.heading,
        titleSmall = typography.label,
        labelLarge = typography.label,
        labelMedium = typography.label,
        labelSmall = typography.meta,
    )
    val materialColors = if (dark) {
        darkColorScheme(
            primary = colors.accent,
            onPrimary = colors.accentInk,
            background = colors.surface0,
            onBackground = colors.text,
            surface = colors.surface1,
            onSurface = colors.text,
            surfaceVariant = colors.surface2,
            onSurfaceVariant = colors.textMuted,
            outline = colors.borderStrong,
            error = colors.danger,
            onError = colors.accentInk,
            scrim = colors.scrim,
        )
    } else {
        lightColorScheme(
            primary = colors.accent,
            onPrimary = colors.accentInk,
            background = colors.surface0,
            onBackground = colors.text,
            surface = colors.surface1,
            onSurface = colors.text,
            surfaceVariant = colors.surface2,
            onSurfaceVariant = colors.textMuted,
            outline = colors.borderStrong,
            error = colors.danger,
            onError = colors.accentInk,
            scrim = colors.scrim,
        )
    }
    CompositionLocalProvider(LocalAviaryColors provides colors, LocalAviaryTypography provides typography) {
        MaterialTheme(colorScheme = materialColors, typography = materialTypography, content = content)
    }
}
