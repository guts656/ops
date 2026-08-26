CREATE TABLE "topologies" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "mode" TEXT NOT NULL DEFAULT 'structured',
  "remark" TEXT NOT NULL DEFAULT '',
  "canvas_data" JSONB NOT NULL DEFAULT '{}',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "topologies_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "topology_nodes" (
  "id" TEXT NOT NULL,
  "topology_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT '稳定',
  "description" TEXT NOT NULL DEFAULT '',
  "x" INTEGER NOT NULL DEFAULT 80,
  "y" INTEGER NOT NULL DEFAULT 80,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "topology_nodes_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "topology_edges" (
  "id" TEXT NOT NULL,
  "topology_id" TEXT NOT NULL,
  "source_id" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "topology_edges_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "topologies_type_idx" ON "topologies"("type");
CREATE INDEX "topologies_mode_idx" ON "topologies"("mode");
CREATE INDEX "topology_nodes_topology_id_idx" ON "topology_nodes"("topology_id");
CREATE INDEX "topology_nodes_type_idx" ON "topology_nodes"("type");
CREATE INDEX "topology_nodes_status_idx" ON "topology_nodes"("status");
CREATE INDEX "topology_edges_topology_id_idx" ON "topology_edges"("topology_id");
CREATE INDEX "topology_edges_source_id_idx" ON "topology_edges"("source_id");
CREATE INDEX "topology_edges_target_id_idx" ON "topology_edges"("target_id");

ALTER TABLE "topology_nodes" ADD CONSTRAINT "topology_nodes_topology_id_fkey" FOREIGN KEY ("topology_id") REFERENCES "topologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "topology_edges" ADD CONSTRAINT "topology_edges_topology_id_fkey" FOREIGN KEY ("topology_id") REFERENCES "topologies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "topology_edges" ADD CONSTRAINT "topology_edges_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "topology_nodes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "topology_edges" ADD CONSTRAINT "topology_edges_target_id_fkey" FOREIGN KEY ("target_id") REFERENCES "topology_nodes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "topologies" ("id", "name", "type", "mode", "remark", "canvas_data", "created_at", "updated_at") VALUES
  ('default-service-topology', '默认服务拓扑', '业务拓扑', 'structured', '可维护节点、依赖线，也可从当前主机和告警动态同步。', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

INSERT INTO "topology_nodes" ("id", "topology_id", "name", "type", "status", "description", "x", "y", "updated_at") VALUES
  ('default-topology-business', 'default-service-topology', '核心业务入口', 'business', '稳定', '用户门户、API 调用与管理端统一入口', 80, 88, CURRENT_TIMESTAMP),
  ('default-topology-gateway', 'default-service-topology', '网关 / 负载均衡', 'middleware', '稳定', 'HTTPS 接入、路由转发、限流与健康检查', 300, 88, CURRENT_TIMESTAMP),
  ('default-topology-ops-app', 'default-service-topology', '运维平台应用', 'service', '重点', '告警、主机、日志、自愈、批处理等平台能力', 535, 88, CURRENT_TIMESTAMP),
  ('default-topology-agent-hosts', 'default-service-topology', '纳管主机集群', 'host', '稳定', 'Windows / Linux 主机与 Agent 采集端', 300, 285, CURRENT_TIMESTAMP),
  ('default-topology-observability', 'default-service-topology', '监控与日志链路', 'service', '稳定', '指标、日志、事件、通知与周报生成', 535, 285, CURRENT_TIMESTAMP),
  ('default-topology-postgres', 'default-service-topology', 'PostgreSQL', 'database', '核心', '业务数据、审计数据、配置与执行记录', 760, 188, CURRENT_TIMESTAMP),
  ('default-topology-note', 'default-service-topology', '维护说明', 'note', '可维护', '支持节点、依赖线、拖拽布局、动态同步和自由画板。', 80, 320, CURRENT_TIMESTAMP);

INSERT INTO "topology_edges" ("id", "topology_id", "source_id", "target_id", "label", "updated_at") VALUES
  ('default-topology-e1', 'default-service-topology', 'default-topology-business', 'default-topology-gateway', 'HTTPS', CURRENT_TIMESTAMP),
  ('default-topology-e2', 'default-service-topology', 'default-topology-gateway', 'default-topology-ops-app', 'API 路由', CURRENT_TIMESTAMP),
  ('default-topology-e3', 'default-service-topology', 'default-topology-ops-app', 'default-topology-postgres', '读写数据', CURRENT_TIMESTAMP),
  ('default-topology-e4', 'default-service-topology', 'default-topology-agent-hosts', 'default-topology-observability', '采集上报', CURRENT_TIMESTAMP),
  ('default-topology-e5', 'default-service-topology', 'default-topology-observability', 'default-topology-ops-app', '告警 / 周报', CURRENT_TIMESTAMP),
  ('default-topology-e6', 'default-service-topology', 'default-topology-observability', 'default-topology-postgres', '留痕存储', CURRENT_TIMESTAMP);

INSERT INTO "permissions" ("key", "label", "created_at") VALUES
  ('topology:manage', '管理服务拓扑', CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO UPDATE SET "label" = EXCLUDED."label";

INSERT INTO "role_permissions" ("id", "role", "permission_key") VALUES
  ('topology-manage-sre', 'sre', 'topology:manage')
ON CONFLICT ("role", "permission_key") DO NOTHING;
