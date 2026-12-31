import org.jetbrains.intellij.platform.gradle.IntelliJPlatformType.PyCharm
import org.jetbrains.kotlin.gradle.dsl.JvmDefaultMode

plugins {
    id("org.jetbrains.kotlin.jvm") version "2.2.20"
    id("org.jetbrains.intellij.platform") version "2.20.1"
}

group = "dev.reviewloop"
version = "0.0.0"

repositories {
    mavenCentral()
    intellijPlatform { defaultRepositories() }
}

dependencies {
    intellijPlatform {
        pycharm("2025.2.6.1")
        pluginVerifier()
    }
    testImplementation("junit:junit:4.13.2")
}

kotlin {
    jvmToolchain(21)
    // Otherwise the compiler adds calls to every method of an interface of the platform.
    compilerOptions { jvmDefault = JvmDefaultMode.NO_COMPATIBILITY }
}

intellijPlatform {
    // For Java and form files. There are none.
    instrumentCode = false
    buildSearchableOptions = false
    pluginConfiguration {
        ideaVersion {
            sinceBuild = "252"
            untilBuild = provider { null }
        }
    }
    pluginVerification {
        ides {
            create(PyCharm, "2025.2.6.1")
            create(PyCharm, "2026.3.2")
        }
    }
}
