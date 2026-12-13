package com.smartrecruitment.app;

import android.app.Activity;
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
import androidx.credentials.exceptions.NoCredentialException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.identity.googleid.GetGoogleIdOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;

@CapacitorPlugin(name = "SmartRecruitmentGoogleSignIn")
public class GoogleSignInPlugin extends Plugin {
    @PluginMethod
    public void signIn(PluginCall call) {
        String serverClientId = call.getString("serverClientId", "");
        String nonce = call.getString("nonce", "");
        if (serverClientId == null || serverClientId.trim().isEmpty()
                || nonce == null || nonce.trim().isEmpty()) {
            call.reject("Thiếu thông tin cấu hình đăng nhập Google.", "INVALID_ARGUMENTS");
            return;
        }

        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Không thể mở hộp thoại đăng nhập Google lúc này.", "SIGN_IN_FAILED");
            return;
        }

        GetGoogleIdOption googleIdOption = new GetGoogleIdOption.Builder()
                .setFilterByAuthorizedAccounts(false)
                .setServerClientId(serverClientId.trim())
                .setAutoSelectEnabled(false)
                .setNonce(nonce.trim())
                .build();

        GetCredentialRequest request = new GetCredentialRequest.Builder()
                .addCredentialOption(googleIdOption)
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
                                call.reject("Không đọc được phản hồi đăng nhập Google. Vui lòng thử lại.", "SIGN_IN_FAILED");
                            }
                            return;
                        }
                        call.reject("Không thể đăng nhập bằng Google trên thiết bị này. Vui lòng thử lại.", "SIGN_IN_FAILED");
                    }

                    @Override
                    public void onError(@NonNull GetCredentialException exception) {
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
                        call.reject("Không thể đăng nhập bằng Google trên thiết bị này. Vui lòng thử lại.", "SIGN_IN_FAILED");
                    }
                });
    }
}
