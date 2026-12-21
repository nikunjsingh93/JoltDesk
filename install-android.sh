#!/bin/bash
# Android build tools for JoltDesk Web. The Dockerfile runs this only after the owner of
# the server accepted the Android SDK licence. The app user owns the SDK, so a project
# that needs another platform or build tools version can add it.
set -euo pipefail
TOOLS=commandlinetools-linux-17093898_latest.zip
TOOLS_SHA1=004febf4fc1c08a429c3a8bb9811ce5b48c69652
GRADLE=9.9.4
GRADLE_SHA256=b2e9488498a2495d12f499d55c9a16fc48b1961ef051d384e13276e333de9f9b
# Capacitor needs Java 21, which Debian 12 does not have.
JDK=https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jdk_x64_linux_hotspot_21.0.13.1_2.tar.gz
JDK_SHA256=bb8a93f9ae6e7a693b2b721e85dbeff26ae1a77447985a8d7afcdd9c7cf6222e
cd /tmp
curl -fsSLo jdk.tar.gz "$JDK"
echo "$JDK_SHA256  jdk.tar.gz" | sha256sum -c -
mkdir -p "$JAVA_HOME"
tar xzf jdk.tar.gz -C "$JAVA_HOME" --strip-components 1
rm jdk.tar.gz
curl -fsSLo tools.zip "https://dl.google.com/android/repository/$TOOLS"
echo "$TOOLS_SHA1  tools.zip" | sha1sum -c -
curl -fsSLo gradle.zip "https://services.gradle.org/distributions/gradle-$GRADLE-bin.zip"
echo "$GRADLE_SHA256  gradle.zip" | sha256sum -c -
mkdir -p "$ANDROID_HOME/cmdline-tools"
unzip -q tools.zip -d "$ANDROID_HOME/cmdline-tools"
mv "$ANDROID_HOME/cmdline-tools/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"
unzip -q gradle.zip -d /opt
mv "/opt/gradle-$GRADLE" /opt/gradle
rm tools.zip gradle.zip
# These paths belong to the data folder, which does not exist during the build.
export ANDROID_USER_HOME=/tmp/android-user
sdk="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
set +o pipefail
yes | "$sdk" --licenses > /dev/null
set -o pipefail
"$sdk" --install platform-tools 'platforms;android-36' 'platforms;android-37.2' 'build-tools;36.0.0' 'build-tools;37.0.0' > /dev/null
rm -rf /tmp/android-user
chown -R node:node "$ANDROID_HOME"
