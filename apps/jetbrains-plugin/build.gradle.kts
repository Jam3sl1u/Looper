import org.jetbrains.intellij.platform.gradle.IntelliJPlatformType.PyCharm
import org.jetbrains.intellij.platform.gradle.IntelliJPlatformType.PyCharmCommunity
import org.jetbrains.intellij.platform.gradle.TestFrameworkType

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
        pycharmCommunity("2025.2.6.5")
        pluginVerifier()
        testFramework(TestFrameworkType.Platform)
    }
    testImplementation("junit:junit:4.13.2")
}

kotlin { jvmToolchain(21) }

intellijPlatform {
    buildSearchableOptions = false
    pluginConfiguration {
        ideaVersion {
            sinceBuild = "252"
            untilBuild = provider { null }
        }
    }
    pluginVerification {
        ides {
            create(PyCharmCommunity, "2025.2.6.5")
            create(PyCharm, "2026.3.2")
        }
    }
}
