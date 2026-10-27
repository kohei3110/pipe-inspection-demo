# 配備・運用

## 実行前ゲート

リソース作成、権限付与、データアップロード、M365公開を自動実行しません。まず対象テナント・Azureサブスクリプション・リージョン・Power BIワークスペースと、利用者・費用上限・通知先・保持期間・ネットワークを承認してください。

`.env.example` は空欄付きの変数名一覧です。実値がない項目は補完せず、処理が明示的に失敗します。秘密やアクセストークンをソース・評価記録・チャットへ貼り付けないでください。

## Azure基盤

`infra/main.bicep` は既存のContainer Apps Environment、ACR、ユーザー割当Managed Identity、Storage、Foundryモデルを利用し、専用リソースグループとContainer Appのみを作ります。AVMパターンを確認したうえで、対象外のサービスを追加する大きな構成ではなく、公式の `avm/res/app/container-app:0.23.0` を採用しています。

既存Managed Identityに対する必要最小限のACR読取り、Storageデータアクセス、Foundryモデル呼出し権限は管理者が確認します。アプリが利用者のPower BI RLSや文書ACLを継承するとは仮定しません。Azure Bot ServiceとM365アプリ登録も別途必要です。

Dockerデーモンを起動し、イメージをビルドして承認済みACRへ配置してください。`infra/main.parameters.json` の各変数へ実値を設定し、特に `AZURE_AGENT_IMAGE` に存在するイメージを指定します。初期のレプリカ範囲は0〜1、CPU 0.5 / メモリー1Giのデモ用構成です。これは応答時間や費用上限を保証しません。

Apple SiliconでAzure配備用イメージを作る場合は `docker build --platform linux/amd64 -t pipe-inspection-demo:amd64 .` とし、ローカルARMイメージをそのまま配備しないでください。Docker Desktopの資格情報ヘルパーで公開イメージ取得が停止する場合は、既存資格情報を変更せず、資格情報を含まない一時Docker設定で匿名取得を確認します。

`azure-prepare` → `azure-validate` → `azure-deploy` の順に、確認済み対象にのみ配備してください。`azd`のFoundry hosted-agent拡張を使ったAgent Service配備ではありません。基盤の変更レビュー・費用通知・監視設定を終えるまで外部配布しません。

Managed IdentityのClient IDを `clientId` と `AZURE_CLIENT_ID` に、テナントIDを `tenantId` に設定します。SDKの `authType` は `UserManagedIdentity` です。Bot登録も同じユーザー割当Managed Identityに対応するものとし、メッセージURLを配備後の `/api/messages` に合わせます。

実モデルはOpenAI互換v1の承認済みAzure HTTPSベースURLを `FOUNDRY_BASE_URL` に、対応するデプロイ名を `FOUNDRY_MODEL` に指定します。構造化JSON出力・日本語・Entra認証の対応を確認してください。モデル名やAPIエンドポイントは推測しません。

## データと権限

合成データはローカル取込後、承認済みのコンテナーへ `CONFIRM_SYNTHETIC_UPLOAD=yes npm run publish:blob` でアップロードできます。コンテナーの作成や匿名公開は行いません。`SNAPSHOT_BLOB` に出力された不変パスを指定します。同じ内容の再実行は重複を作らず、既存版を上書きしません。

`ACCESS_POLICY_JSON` は、検証済みの `tenantId`、`userId`、`upn`、`areas` を持つ配列です。同一ユーザーやUPNの重複を拒否し、エージェントとPower BI生成に同じ表を渡します。サンプルのローカル利用者はクラウドの許可リストとして使えません。

権限変更時はアプリのアクセス表を更新・再起動し、Power BIモデルも再生成・再公開したうえで非管理者利用者で確認します。静的デモ設定のため、更新操作前に権限変更が即時反映されるとは保証しません。即時失効が必要な実業務への移行には、両側で参照する動的な認可基盤が必要です。

原本取得の `/evidence/…` はクラウドでは `EVIDENCE_AUDIENCE` 宛てのEntra v2委任トークンと `Evidence.Read` スコープを要求します。ブラウザー向けには、Container Appsの組込みEntra認証・token storeを管理者が構成したうえで `EVIDENCE_EASYAUTH=true` を設定すると、サインインへ遷移し、復帰後の委任アクセストークンを署名・発行者・宛先・有効期限・スコープまで再検証します。ヘッダー内のユーザー名だけは信用しません。

組込み認証のログイン要求には自アプリの `Evidence.Read` スコープを含め、APIが期待するaudienceのアクセストークンをtoken storeが渡すように設定・同意します。`/api/messages` とヘルスチェックは対話型ログインの対象から除外し、BotのJWT検証を維持してください。設定不備でtoken storeがトークンを渡さない場合は失敗を明示し、匿名公開・SASリンクへ迂回しません。**実テナントでのサインイン・復帰・失効の確認は未実施**のため、原本を含むM365デモの完成条件はまだ未達です。

## Power BIとM365公開

Power BIの配置先を確認後、モデルとレポートを既存ワークスペースへ公開します。モデルには空のUserAccessが入っているため、実アクセス表を使って再生成し、Power BIポータルでViewerロールへの所属を設定してください。管理者権限での表示確認とRLSの確認は分けます。

実際のワークスペース名を `FABRIC_WORKSPACE_NAME` に設定し、`npm run publish:fabric -- --model-only` でまずモデルを作成し、続いて `npm run publish:fabric` でレポートまで進められます。発行前に容量がActiveであることを確認し、既存同名アイテムは上書きしません。全定義部品を送信し、非同期操作を完了まで追跡します。作成の受領情報は `artifacts/fabric-publication.json` に永続化し、未完了のPOSTを無言で再送しません。レポートは実際の発行済みモデルの表・列・指標を照合してから結合します。

現在の作成試行は配置先容量がSuspendedのため `ModelOperationFailedDueToInvalidCapacityException` で失敗し、モデル・レポートはいずれも作成されていません。容量の再開は継続課金に影響するため自動実行しません。容量と権限の準備後に再実行してください。M365アプリカタログも現在のトークンでは必要スコープがなく403です。M365用の適切な権限での認証が必要であり、Azure CLI自体へ広範な追加権限を勝手に付与することはありません。

実モデルのDAX、更新、表示、ドリル・フィルター、原本リンクを確認後、確認したデータ版を `POWERBI_SNAPSHOT_ID`、レポート長形式URLを `POWERBI_REPORT_URL` に設定します。版が一致しないとエージェントはレポートリンクを返しません。Bicep初期配備後に両変数を環境設定へ追加してください。

`TEAMS_APP_ID`、`BOT_ID`、`AGENT_URL`、開発者Webサイト・プライバシー・利用規約の実URLを設定し、`npm run package:app` でZIPを作成します。生成物は `appPackage/build/` に保存し、Agents Toolkitでテナント検証・インストール・公開を実施します。パッケージ生成だけでCopilotへ公開されたとは扱いません。

## 運用・停止・復旧

- 監査ログは相関ID、処理種別、結果、データ版、処理時間をJSONで標準出力へ送ります。取込の例外とCLI非ゼロ終了も監視対象にします。既存Container Apps EnvironmentのLog Analytics接続とアラート・通知先は配備前に確認してください。
- Blobの `state/` は会話単位の最小限の条件だけを保存し、24時間で読取り時失効します。**物理削除は別です。** 承認済み保持期間に基づくBlobライフサイクル削除を設定してください。内部思考や生の質問本文は監査ログへ保存しません。
- コンテナー再起動後も、会話条件はBlobへ永続化されます。ETag競合は再試行を要求し、別ターンの条件を無言で上書きしません。
- データ訂正・削除は管理用取込で次版を作成し、Power BI再生成・公開・整合確認後にアプリの `SNAPSHOT_BLOB` を切替えます。旧版と新しいレポートを同じ条件として混在させません。
- 障害時は対象アプリを配布対象から外し、確認済みの旧イメージ・データ版へ戻します。アプリ利用者は最終判断を通常業務の承認経路へ戻してください。推奨候補を自動実行する経路はありません。
- ローカルの会話状態は `artifacts/state/` に保存されます。異常終了で `.lock` が残った場合は、その会話を処理するプロセスがいないことを確認して該当ファイルだけを削除します。広範囲のプロセス停止・ファイル削除は行いません。
