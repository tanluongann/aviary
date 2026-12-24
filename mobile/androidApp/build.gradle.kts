import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.androidApplication)
    alias(libs.plugins.kotlinAndroid)
}

// The bridge host baked into release builds (repo variable AVIARY_DOMAIN) — never personal data.
// A full http(s) origin may be passed for local development (e.g. http://10.0.2.2:4173).
val aviaryHost = (project.findProperty("aviaryHost") ?: System.getenv("AVIARY_DOMAIN") ?: "aviary.example.com")
    .toString().trim().ifEmpty { "aviary.example.com" }
val defaultBridgeUrl = if (aviaryHost.startsWith("http://") || aviaryHost.startsWith("https://")) {
    aviaryHost.trimEnd('/')
} else {
    "https://${aviaryHost.trimEnd('/')}"
}
val aviaryVersionName = (project.findProperty("aviaryVersion") ?: "0.4.0").toString().trim().removePrefix("v")
    .ifEmpty { "0.4.0" }
val aviaryVersionParts = aviaryVersionName.replace(Regex("^[vV]"), "").split(".")
    .map { it.replace(Regex("[^0-9].*$"), "").toIntOrNull() ?: 0 }
val aviaryVersionCode = (project.findProperty("aviaryVersionCode")?.toString()?.toIntOrNull())
    ?: ((aviaryVersionParts.getOrElse(0) { 0 }) * 10000 +
        (aviaryVersionParts.getOrElse(1) { 0 }) * 100 +
        (aviaryVersionParts.getOrElse(2) { 0 }))

// Same signing key as the previous Android builds; CI decodes ANDROID_KEYSTORE_BASE64 to this path.
val keystorePath = System.getenv("ANDROID_KEYSTORE_PATH") ?: "signing/aviary.p12"
val keystore = rootProject.file(keystorePath)
val hasKeystore = keystore.exists()

android {
    namespace = "com.aviary.app"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.aviary.app"
        minSdk = 24
        targetSdk = 35
        versionCode = aviaryVersionCode
        versionName = aviaryVersionName
        buildConfigField("String", "DEFAULT_BRIDGE_URL", "\"${defaultBridgeUrl.replace("\\", "\\\\").replace("\"", "\\\"")}\"")
    }

    buildFeatures {
        buildConfig = true
    }

    signingConfigs {
        create("release") {
            if (hasKeystore) {
                storeFile = keystore
                storeType = "pkcs12"
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS") ?: "aviary"
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD") ?: System.getenv("ANDROID_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (hasKeystore) signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.ktx)
    implementation(libs.androidx.webkit)
}
