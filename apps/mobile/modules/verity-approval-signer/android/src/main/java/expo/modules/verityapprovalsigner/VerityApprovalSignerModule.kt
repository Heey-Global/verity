package expo.modules.verityapprovalsigner

import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.util.Base64
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.math.BigInteger
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.util.UUID

class VerityApprovalSignerModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("VerityApprovalSigner")

    AsyncFunction("availability") { ->
      val status = biometricAvailability()
      if (status != "available") return@AsyncFunction status
      val probeAlias = alias(UUID.randomUUID().toString())
      try {
        generateKey(probeAlias)
        "available"
      } catch (_: Exception) {
        "hardware_unavailable"
      } finally {
        runCatching { keyStore().deleteEntry(probeAlias) }
      }
    }

    AsyncFunction("createKey") { promise: Promise ->
      val status = biometricAvailability()
      if (status != "available") {
        promise.reject("ERR_APPROVAL_SIGNER_UNAVAILABLE", status, null)
        return@AsyncFunction
      }
      val handle = UUID.randomUUID().toString()
      val alias = alias(handle)
      try {
        val pair = generateKey(alias)
        val point = (pair.public as ECPublicKey).w
        val publicKey = byteArrayOf(4) + coordinate(point.affineX) + coordinate(point.affineY)
        promise.resolve(mapOf("handle" to handle, "publicKey" to base64(publicKey)))
      } catch (error: Exception) {
        runCatching { keyStore().deleteEntry(alias) }
        promise.reject("ERR_APPROVAL_KEY_CREATION", "Could not create an approval key", error)
      }
    }

    AsyncFunction("deleteKey") { handle: String ->
      require(UUID.fromString(handle).toString() == handle)
      keyStore().deleteEntry(alias(handle))
    }

    AsyncFunction("sign") { handle: String, text: String, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null || biometricAvailability() != "available") {
        promise.reject("ERR_APPROVAL_SIGNER_UNAVAILABLE", "Biometric signing is unavailable", null)
        return@AsyncFunction
      }
      try {
        require(UUID.fromString(handle).toString() == handle)
        val key = keyStore().getKey(alias(handle), null) as? PrivateKey
          ?: throw IllegalStateException("Approval key is missing")
        check(hardwareBacked(key))
        val signature = Signature.getInstance("SHA256withECDSA").apply { initSign(key) }
        val executor = activity.mainExecutor
        executor.execute {
          try {
            val prompt = BiometricPrompt.Builder(activity)
              .setTitle("Approve Secret Safe operation")
              .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
              .setNegativeButton("Cancel", executor) { _, _ ->
                promise.reject("ERR_APPROVAL_SIGNING_CANCELLED", "Approval cancelled", null)
              }
              .build()
            prompt.authenticate(
              BiometricPrompt.CryptoObject(signature),
              CancellationSignal(),
              executor,
              object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                  promise.reject("ERR_APPROVAL_BIOMETRICS", errString.toString(), null)
                }

                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                  try {
                    val authorized = checkNotNull(result.cryptoObject?.signature)
                    authorized.update(text.toByteArray(Charsets.UTF_8))
                    promise.resolve(base64(authorized.sign()))
                  } catch (error: Exception) {
                    promise.reject("ERR_APPROVAL_SIGNING", "Could not sign the approval", error)
                  }
                }
              }
            )
          } catch (error: Exception) {
            promise.reject("ERR_APPROVAL_BIOMETRICS", "Could not open the biometric prompt", error)
          }
        }
      } catch (error: Exception) {
        promise.reject("ERR_APPROVAL_SIGNING", "Could not load the approval key", error)
      }
    }
  }

  private fun biometricAvailability(): String {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return "android_version"
    val context: Context = appContext.reactContext ?: return "native_module_unavailable"
    val manager = context.getSystemService(BiometricManager::class.java)
      ?: return "hardware_unavailable"
    return when (manager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)) {
      BiometricManager.BIOMETRIC_SUCCESS -> "available"
      BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "biometrics_not_enrolled"
      BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE -> "biometrics_temporarily_unavailable"
      else -> "hardware_unavailable"
    }
  }

  private fun generateKey(alias: String): KeyPair {
    val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, PROVIDER)
    generator.initialize(
      KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
        .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
        .setDigests(KeyProperties.DIGEST_SHA256)
        .setUserAuthenticationRequired(true)
        .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
        .setInvalidatedByBiometricEnrollment(true)
        .build()
    )
    return generator.generateKeyPair().also { check(hardwareBacked(it.private)) }
  }

  private fun hardwareBacked(key: PrivateKey): Boolean {
    val factory = KeyFactory.getInstance(key.algorithm, PROVIDER)
    val info = factory.getKeySpec(key, KeyInfo::class.java)
    if (!info.isUserAuthenticationRequired ||
      !info.isUserAuthenticationRequirementEnforcedBySecureHardware) return false
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      info.securityLevel == KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT ||
        info.securityLevel == KeyProperties.SECURITY_LEVEL_STRONGBOX
    } else {
      @Suppress("DEPRECATION")
      info.isInsideSecureHardware
    }
  }

  private fun coordinate(value: BigInteger): ByteArray =
    value.toByteArray().let { bytes ->
      if (bytes.size > 32) bytes.copyOfRange(bytes.size - 32, bytes.size)
      else ByteArray(32 - bytes.size) + bytes
    }

  private fun keyStore() = KeyStore.getInstance(PROVIDER).apply { load(null) }

  private fun alias(handle: String) = "global.heey.verity.safe-approval.$handle"

  private fun base64(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)

  private companion object {
    const val PROVIDER = "AndroidKeyStore"
  }
}
