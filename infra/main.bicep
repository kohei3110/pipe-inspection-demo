targetScope = 'subscription'

@minLength(1)
@maxLength(32)
param environmentName string
param location string
param containerEnvironmentResourceId string
param registryServer string
param managedIdentityResourceId string
param managedIdentityClientId string
param tenantId string
param agentImage string
param foundryBaseUrl string
param foundryModel string
param storageAccountUrl string
param storageContainer string
param snapshotBlob string
param evidenceAudience string
@secure()
param accessPolicyJson string

var suffix = take(uniqueString(subscription().id, environmentName, location), 8)
var tags = {
  'azd-env-name': environmentName
  workload: 'synthetic-pipe-inspection-demo'
}
resource group 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: 'rg-pipe-${environmentName}-${suffix}'
  location: location
  tags: tags
}
module app 'br/public:avm/res/app/container-app:0.23.0' = {
  name: 'inspection-agent'
  scope: group
  params: {
    name: 'ca-pipe-${suffix}'
    location: location
    tags: union(tags, { 'azd-service-name': 'agent' })
    environmentResourceId: containerEnvironmentResourceId
    ingressTargetPort: 3978
    ingressAllowInsecure: false
    enableTelemetry: false
    managedIdentities: {
      userAssignedResourceIds: [managedIdentityResourceId]
    }
    registries: [{
      server: registryServer
      identity: managedIdentityResourceId
    }]
    scaleSettings: {
      minReplicas: 0
      maxReplicas: 1
    }
    secrets: [{ name: 'access-policy', value: accessPolicyJson }]
    containers: [{
      name: 'agent'
      image: agentImage
      resources: {
        cpu: json('0.5')
        memory: '1Gi'
      }
      env: [
        { name: 'NODE_ENV', value: 'production' }
        { name: 'RUNTIME_MODE', value: 'production' }
        { name: 'PORT', value: '3978' }
        { name: 'tenantId', value: tenantId }
        { name: 'clientId', value: managedIdentityClientId }
        { name: 'authType', value: 'UserManagedIdentity' }
        { name: 'AZURE_CLIENT_ID', value: managedIdentityClientId }
        { name: 'CloudAdapterOptions__validateServiceUrl', value: 'true' }
        { name: 'FOUNDRY_BASE_URL', value: foundryBaseUrl }
        { name: 'FOUNDRY_MODEL', value: foundryModel }
        { name: 'STORAGE_ACCOUNT_URL', value: storageAccountUrl }
        { name: 'STORAGE_CONTAINER', value: storageContainer }
        { name: 'SNAPSHOT_BLOB', value: snapshotBlob }
        { name: 'EVIDENCE_AUDIENCE', value: evidenceAudience }
        { name: 'ACCESS_POLICY_JSON', secretRef: 'access-policy' }
      ]
      probes: [
        {
          type: 'Liveness'
          httpGet: { path: '/health/live', port: 3978, scheme: 'HTTP' }
          initialDelaySeconds: 10
          periodSeconds: 30
        }
        {
          type: 'Readiness'
          httpGet: { path: '/health/ready', port: 3978, scheme: 'HTTP' }
          initialDelaySeconds: 5
          periodSeconds: 10
        }
      ]
    }]
  }
}
output AZURE_RESOURCE_GROUP string = group.name
output AZURE_CONTAINER_REGISTRY_ENDPOINT string = registryServer
output AGENT_URL string = 'https://${app.outputs.fqdn}'
