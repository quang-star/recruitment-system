package com.smartrecruitment.app;

import android.app.Activity;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException;
import androidx.credentials.exceptions.GetCredentialUnsupportedException;
import androidx.credentials.exceptions.NoCredentialException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;

@CapacitorPlugin(name = "SmartRecruitmentGoogleSignIn")
public class GoogleSignInPlugin extends Plugin {
    private static final String TAG = "GoogleSignInPlugin";

    @PluginMethod
    public void signIn(PluginCall call) {
        String serverClientId = call.getString("serverClientId", "");
        String nonce = call.getString("nonce", "");
        String trimmedClientId = serverClientId == null ? "" : serverClientId.trim();
        String trimmedNonce = nonce == null ? "" : nonce.trim();
        if (trimmedClientId.isEmpty() || trimmedNonce.isEmpty()) {
            call.reject("Thiếu thông tin cấu hình đăng nhập Google.", "INVALID_ARGUMENTS");
            return;
        }

        Activity activity = getActivity();
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
            call.reject("Không thể mở hộp thoại đăng nhập Google lúc này.", "SIGN_IN_FAILED");
            return;
        }

        activity.runOnUiThread(() -> {
            if (activity.isFinishing() || activity.isDestroyed()) {
                call.reject("Không thể mở hộp thoại đăng nhập Google lúc này.", "SIGN_IN_FAILED");
                return;
            }

            try {
                GetSignInWithGoogleOption signInWithGoogleOption =
                        new GetSignInWithGoogleOption.Builder(trimmedClientId)
                                .setNonce(trimmedNonce)
                                .build();

                GetCredentialRequest request = new GetCredentialRequest.Builder()
                        .addCredentialOption(signInWithGoogleOption)
                        .build();

                CredentialManager credentialManager = CredentialManager.create(activity);
                credentialManager.getCredentialAsync(
                        activity,
                        request,
                        null,
                        ContextCompat.getMainExecutor(activity),
                        new CredentialManagerCallback<>() {
                            @Override
                            public void onResult(GetCredentialResponse result) {
                                Credential credential = result.getCredential();
                                if (credential instanceof CustomCredential
                                        && GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
                                    try {
                                        GoogleIdTokenCredential googleCredential =
                                                GoogleIdTokenCredential.createFrom(credential.getData());
                                        String idToken = googleCredential.getIdToken();
                                        if (idToken == null || idToken.trim().isEmpty()) {
                                            call.reject("Không nhận được mã xác thực từ Google. Vui lòng thử lại.", "SIGN_IN_FAILED");
                                            return;
                                        }
                                        JSObject payload = new JSObject();
                                        payload.put("credential", idToken);
                                        call.resolve(payload);
                                    } catch (Exception exception) {
                                        Log.e(TAG, "Failed to parse Google credential: " + exception.getClass().getSimpleName());
                                        call.reject("Không đọc được phản hồi đăng nhập Google. Vui lòng thử lại.", "SIGN_IN_FAILED");
                                    }
                                    return;
                                }
                                call.reject("Không thể đăng nhập bằng Google trên thiết bị này. Vui lòng thử lại.", "SIGN_IN_FAILED");
                            }

                            @Override
                            public void onError(@NonNull GetCredentialException exception) {
                                Log.w(TAG, "Google sign-in failed with type=" + exception.getType());
                                if (exception instanceof GetCredentialCancellationException) {
                                    call.reject("Bạn đã hủy đăng nhập Google.", "CANCELLED");
                                    return;
                                }
                                if (exception instanceof NoCredentialException) {
                                    call.reject(
                                            "Không tìm thấy tài khoản Google khả dụng trên thiết bị. Vui lòng đăng nhập tài khoản Google trong cài đặt máy rồi thử lại.",
                                            "NO_CREDENTIAL");
                                    return;
                                }
                                if (exception instanceof GetCredentialProviderConfigurationException
                                        || exception instanceof GetCredentialUnsupportedException) {
                                    call.reject(
                                            "Thiết bị chưa hỗ trợ hoặc thiếu Google Play Services để đăng nhập Google.",
                                            "PROVIDER_UNAVAILABLE");
                                    return;
                                }
                                String message = exception.getMessage();
                                if (message != null && (message.contains("28444")
                                        || message.contains("Developer console is not set up correctly"))) {
                                    call.reject(
                                            "Bản APK này chưa được khai báo OAuth Client Android (package com.smartrecruitment.app và SHA-1) trên Google Cloud.",
                                            "DEVELOPER_CONFIGURATION_ERROR");
                                    return;
                                }
                                call.reject("Không thể đăng nhập bằng Google trên thiết bị này. Vui lòng thử lại.", "SIGN_IN_FAILED");
                            }
                        });
            } catch (Exception exception) {
                Log.e(TAG, "Failed to launch Google Credential Manager: " + exception.getClass().getSimpleName());
                call.reject("Không thể mở hộp thoại đăng nhập Google lúc này. Vui lòng thử lại.", "SIGN_IN_FAILED");
            }
        });
    }
}
