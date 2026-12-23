import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.kotlinMultiplatform)
    alias(libs.plugins.androidApplication)
    alias(libs.plugins.composeMultiplatform)
    alias(libs.plugins.composeCompiler)
    alias(libs.plugins.kotlinSerialization)
}

// The bridge host baked into release builds (repo variable AVIARY_DOMAIN) — never personal data.
val aviaryHost = (project.findProperty("aviaryHost") ?: System.getenv("AVIARY_DOMAIN") ?: "aviary.example.com")
    .toString().trim().ifEmpty { "aviary.example.com" }
val aviaryVersionName = (project.findProperty("aviaryVersion") ?: "0.4.0").toString().trim().removePrefix("v")
    .ifEmpty { "0.4.0" }
val aviaryVersionParts = aviaryVersionName.replace(Regex("^[vV]"), "").split(".")
    .map { it.replace(Regex("[^0-9].*$"), "").toIntOrNull() ?: 0 }
val aviaryVersionCode = (project.findProperty("aviaryVersionCode")?.toString()?.toIntOrNull())
    ?: ((aviaryVersionParts.getOrElse(0) { 0 }) * 10000 +
        (aviaryVersionParts.getOrElse(1) { 0 }) * 100 +
        (aviaryVersionParts.getOrElse(2) { 0 }))

// The signing key is supplied by CI (or a local signing/aviary.p12); nothing secret lives in git.
val keystorePath = System.getenv("ANDROID_KEYSTORE_PATH") ?: "signing/aviary.p12"
val keystore = rootProject.file(keystorePath)
val hasKeystore = keystore.exists()

kotlin {
    androidTarget {
        compilerOptions {
            jvmTarget.set(JvmTarget.JVM_17)
        }
    }
    listOf(iosX64(), iosArm64(), iosSimulatorArm64()).forEach { iosTarget ->
        iosTarget.binaries.framework {
            baseName = "ComposeApp"
            isStatic = true
        }
    }

    sourceSets {
        commonMain.dependencies {
            implementation(compose.runtime)
            implementation(compose.foundation)
            implementation(compose.material3)
            implementation(compose.ui)
            implementation(libs.compose.backhandler)
            implementation(compose.components.resources)
            implementation(libs.kotlinx.coroutines.core)
            implementation(libs.kotlinx.serialization.json)
            implementation(libs.ktor.client.core)
            implementation(libs.ktor.client.content.negotiation)
            implementation(libs.ktor.serialization.kotlinx.json)
            implementation(libs.multiplatform.settings)
            implementation(libs.coil.compose)
            implementation(libs.coil.network.ktor3)
        }
        commonTest.dependencies {
            implementation(kotlin("test"))
            implementation(libs.kotlinx.coroutines.test)
            implementation(libs.ktor.client.mock)
        }
        androidMain.dependencies {
            implementation(libs.androidx.activity.compose)
            implementation(libs.androidx.core.ktx)
            implementation(libs.androidx.browser)
            implementation(libs.androidx.security.crypto)
            implementation(libs.kotlinx.coroutines.android)
            implementation(libs.ktor.client.okhttp)
        }
        iosMain.dependencies {
            implementation(libs.ktor.client.darwin)
        }
    }
}

android {
    namespace = "com.aviary.app"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.aviary.app"
        minSdk = 24
        targetSdk = 35
        versionCode = aviaryVersionCode
        versionName = aviaryVersionName
        manifestPlaceholders["aviaryHost"] = aviaryHost
        buildConfigField("String", "DEFAULT_BRIDGE_URL", "\"https://$aviaryHost\"")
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

    packaging {
        resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }
}

compose.resources {
    publicResClass = true
    packageOfResClass = "com.aviary.app.resources"
}
