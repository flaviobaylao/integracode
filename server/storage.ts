import { calculateDeliveryDays } from '@shared/deliveryDaysCalculator';
import { contatoPadraoPF, garantirContatoPF } from "./contato-pf";
import {
  users,
  routes,
  customers,
  products,
  productReviews,
  salesCards,
  orderHistory,
  messageTemplates,
  messageHistory,
  systemSettings,
  locations,
  salesGoals,
  billings,
  visitAgenda,
  dailyRoutes,
  routeCheckpoints,
  deliveryRoutes,
  deliveryRouteStops,
  deliveryDrivers,
  leads,
  leadVisits,
  chatAgents,
  chatCustomers,
  chatConversations,
  chatMessages,
  chatReports,
  chatAuditLog,
  chatProducts,
  chatQuickMessages,
  chatOrders,
  chatDeliveries,
  chatDeliveryRejectionReasons,
  whatsappConversationAnalysis,
  knowledgeBase,
  activeCustomers,
  phoneNumberMappings,
  chatAiSettings,
  chatAiLogs,
  type User,
  type UpsertUser,
  type Route,
  type InsertRoute,
  type InsertCustomer,
  type Customer,
  type CustomerWithSeller,
  type InsertProduct,
  type Product,
  type InsertProductReview,
  type ProductReview,
  type InsertSalesCard,
  type SalesCard,
  type SalesCardWithRelations,
  type InsertOrderHistory,
  type OrderHistory,
  type InsertMessageTemplate,
  type MessageTemplate,
  type InsertMessageHistory,
  type MessageHistory,
  type Location,
  type InsertLocation,
  type SalesGoal,
  type InsertSalesGoal,
  type Billing,
  type InsertBilling,
  type PendingDelivery,
  type Lead,
  type InsertLead,
  type LeadVisit,
  type InsertLeadVisit,
  type ChatAgent,
  type InsertChatAgent,
  type ChatCustomer,
  type InsertChatCustomer,
  type UpdateChatCustomer,
  type ChatConversation,
  type InsertChatConversation,
  type UpdateChatConversation,
  type ChatMessage,
  type InsertChatMessage,
  type ChatReport,
  type InsertChatReport,
  type ChatAuditLog,
  type InsertChatAuditLog,
  type ChatProduct,
  type InsertChatProduct,
  type ChatQuickMessage,
  type InsertChatQuickMessage,
  type ChatOrder,
  type InsertChatOrder,
  type ChatDelivery,
  type InsertChatDelivery,
  type ChatDeliveryRejectionReason,
  type InsertChatDeliveryRejectionReason,
  type WhatsappConversationAnalysis,
  type InsertWhatsappConversationAnalysis,
  type KnowledgeBase,
  type InsertKnowledgeBase,
  type ActiveCustomer,
  type InsertActiveCustomer,
  type ActiveCustomerWithVisits,
  type ChatAiSettings,
  type InsertChatAiSettings,
  type ChatAiLog,
  type InsertChatAiLog,
  insertSystemSettingSchema,
  phonebookContacts,
  AGENT_COLORS,
  virtualAttendanceStats,
  omieInstances,
  fiscalScenarios,
  digitalCertificates,
  fiscalInvoices,
  fiscalInvoiceItems,
  fiscalInvoiceEvents,
  fiscalBackups,
  inventoryLots,
  inventoryMovements,
  type PhonebookContact,
  type InsertPhonebookContact,
  type VirtualAttendanceStat,
  type OmieInstance,
  type InsertOmieInstance,
  type FiscalScenario,
  type InsertFiscalScenario,
  type DigitalCertificate,
  type InsertDigitalCertificate,
  type FiscalInvoice,
  type InsertFiscalInvoice,
  type FiscalInvoiceItem,
  type InsertFiscalInvoiceItem,
  type FiscalInvoiceEvent,
  type InsertFiscalInvoiceEvent,
  type FiscalBackup,
  type InsertFiscalBackup,
  type InventoryLot,
  type InsertInventoryLot,
  type InventoryMovement,
  type InsertInventoryMovement,
  billingPipeline,
  type BillingPipeline,
  type InsertBillingPipeline,
  chartOfAccounts,
  financialAccounts,
  receivables,
  receivablePayments,
  payables,
  payablePayments,
  spedExports,
  accountMovements,
  pixCharges,
  type ChartOfAccount,
  type InsertChartOfAccount,
  type FinancialAccount,
  type InsertFinancialAccount,
  type AccountMovement,
  type InsertAccountMovement,
  type PixCharge,
  type InsertPixCharge,
  type Receivable,
  type InsertReceivable,
  type ReceivablePayment,
  type InsertReceivablePayment,
  type Payable,
  type InsertPayable,
  type PayablePayment,
  type InsertPayablePayment,
  type SpedExport,
  type InsertSpedExport,
} from "@shared/schema";
import { db } from "./db";
import { sanitizeOrderLines } from "./order-lines";
import { eq, and, desc, asc, gte, lte, gt, lt, sql, inArray, or, isNotNull, isNull, ne, like, getTableColumns } from "drizzle-orm";
// Garante uma unica vez por processo o valor 'lixeira' no enum billing_pipeline_stage.
let __lixeiraEnumReady = false;
import { toZonedTime, fromZonedTime } from 'date-fns-tz';
import { calculateNextVisitDate } from "@shared/visitSchedule";
// Hora oficial do Brasil — regra unica em shared/tempo.ts.
import { agora, hojeBR, diaBR, dataCalendario, instanteBR } from '@shared/tempo';

// 📷 Coluna aditiva com a foto do check-in de LEAD na própria parada da rota (criada sob demanda).
let __leadPhotoColReady: Promise<void> | null = null;
import { analisarTelefoneBR as __analisarTelefoneBR } from "../shared/telefone";
/** Telefone no padrão do Integra: correto fica igual, fora do padrão é corrigido, inválido vira ''. */
function telefoneNoPadrao(v: any): string {
  try {
    const a = __analisarTelefoneBR(v);
    return a.valido ? a.novo : '';
  } catch { return String(v ?? ''); }
}

export function ensureLeadPhotoColumn(): Promise<void> {
  if (!__leadPhotoColReady) {
    __leadPhotoColReady = db.execute(sql`ALTER TABLE route_checkpoints ADD COLUMN IF NOT EXISTS lead_photo text`)
      .then(() => undefined)
      .catch((e: any) => { __leadPhotoColReady = null; throw e; });
  }
  return __leadPhotoColReady;
}
import { whereDebitoVivoSql, PISO_DEBITO_BLOQUEIO } from "./divida-viva";

export interface IStorage {
  getAgentDetailedStats(): Promise<Array<{ 
    id: string; 
    name: string; 
    email: string;
    status: string;
    color: string;
    lastActivity?: Date;
    messagesAnswered: number;
    messagesToRespond: number;
  }>>;

  // User operations
  getUser(id: string): Promise<User | undefined>;
  getUserByEmail(email: string): Promise<User | undefined>;
  getUserByOmieVendorCode(omieVendorCode: string): Promise<User | undefined>;
  getUsers(): Promise<User[]>;
  upsertUser(user: UpsertUser): Promise<User>;
  createUser(user: UpsertUser): Promise<User>;
  updateUser(id: string, user: Partial<UpsertUser>): Promise<User>;
  updateUserPassword(id: string, hashedPassword: string): Promise<User>;
  deleteUser(id: string): Promise<void>;
  
  // Route operations
  getRoutes(): Promise<Route[]>;
  getRoute(id: string): Promise<Route | undefined>;
  getRouteByName(name: string): Promise<Route | undefined>;
  createRoute(route: InsertRoute): Promise<Route>;
  updateRoute(id: string, route: Partial<InsertRoute>): Promise<Route>;
  deleteRoute(id: string): Promise<void>;
  getRoutesBySellerId(sellerId: string): Promise<Route[]>;
  
  // Customer operations
  getCustomers(sellerId?: string, opts?: { incluirInativos?: boolean }): Promise<CustomerWithSeller[]>;
  getAllCustomers(): Promise<Customer[]>;
  getCustomer(id: string): Promise<CustomerWithSeller | undefined>;
  getCustomerByCpf(cpf: string): Promise<Customer | undefined>;
  getCustomerByCnpj(cnpj: string): Promise<Customer | undefined>;
  getCustomerByDocument(document: string): Promise<Customer | undefined>;
  getCustomerByPhone(phone: string): Promise<CustomerWithSeller | undefined>;
  createCustomer(customer: InsertCustomer): Promise<Customer>;
  updateCustomer(id: string, customer: Partial<InsertCustomer>): Promise<Customer>;
  inactivateCustomer(customerId: string, currentCardId: string): Promise<{ customer: Customer; deletedCards: number }>;
  deleteCustomer(id: string): Promise<void>;
  getCustomersByRoute(route: string): Promise<Customer[]>;
  getCustomersByWeekday(weekday: string, sellerId?: string): Promise<Customer[]>;
  getCustomersForDate(sellerId: string, date: Date): Promise<Customer[]>;
  getCustomersFromPlannedVisits(sellerId: string, date: Date): Promise<Customer[]>;
  
  // Product operations
  getProducts(): Promise<Product[]>;
  getProduct(id: string): Promise<Product | undefined>;
  getProductByOmieCode(omieCode: string): Promise<Product | undefined>;
  createProduct(product: InsertProduct): Promise<Product>;
  updateProduct(id: string, product: Partial<InsertProduct>): Promise<Product>;
  deleteProduct(id: string): Promise<void>;
  
  // Product review operations
  createProductReview(review: InsertProductReview): Promise<ProductReview>;
  getProductReviews(productId: string): Promise<ProductReview[]>;
  getAllProductReviews(): Promise<ProductReview[]>;
  updateProductReview(id: string, data: Partial<InsertProductReview>): Promise<ProductReview>;
  deleteProductReview(id: string): Promise<void>;
  
  // Sales card operations
  getSalesCards(sellerId?: string, filters?: { routeDay?: string; status?: string }): Promise<SalesCardWithRelations[]>;
  getSalesCard(id: string): Promise<SalesCardWithRelations | undefined>;
  createSalesCard(salesCard: InsertSalesCard): Promise<SalesCard>;
  updateSalesCard(id: string, salesCard: Partial<InsertSalesCard>): Promise<SalesCard>;
  deleteSalesCard(id: string, opts?: { force?: boolean }): Promise<void>;
  deleteAllSalesCards(): Promise<number>;
  getSalesCardsByDate(date: Date, sellerId?: string, customerId?: string): Promise<SalesCardWithRelations[]>;
  getOverdueSalesCards(sellerId?: string): Promise<SalesCardWithRelations[]>;
  duplicateSalesCard(id: string, newDate: Date): Promise<SalesCard>;
  getOrCreatePermanentCard(customerId: string, sellerId: string): Promise<SalesCard>;
  getPermanentCardByCustomer(customerId: string): Promise<SalesCard | undefined>;
  
  // Order history operations
  createOrderHistory(order: InsertOrderHistory): Promise<OrderHistory>;
  getOrderHistoryByCard(salesCardId: string): Promise<OrderHistory[]>;
  getOrderHistoryById(id: string): Promise<OrderHistory | undefined>;
  updateOrderHistory(id: string, order: Partial<InsertOrderHistory>): Promise<OrderHistory>;
  deleteOrderHistory(id: string): Promise<void>;
  
  // Message template operations
  getMessageTemplates(): Promise<MessageTemplate[]>;
  getMessageTemplate(id: string): Promise<MessageTemplate | undefined>;
  createMessageTemplate(template: InsertMessageTemplate): Promise<MessageTemplate>;
  updateMessageTemplate(id: string, template: Partial<InsertMessageTemplate>): Promise<MessageTemplate>;
  deleteMessageTemplate(id: string): Promise<void>;
  
  // Message history operations
  getMessageHistory(customerId?: string): Promise<MessageHistory[]>;
  createMessageHistory(history: InsertMessageHistory): Promise<MessageHistory>;
  
  // Delivery operations
  updateSalesCardDeliveryStatus(id: string, data: any): Promise<SalesCard>;
  getSalesCardByTrackingCode(trackingCode: string): Promise<SalesCard | undefined>;
  getPendingDeliveries(): Promise<PendingDelivery[]>;
  createDeliveryHistory(data: any): Promise<any>;
  getDeliveryHistory(salesCardId: string): Promise<any[]>;
  getDeliveryDrivers(): Promise<any[]>;
  getActiveDeliveryDrivers(): Promise<any[]>;
  createDeliveryDriver(data: any): Promise<any>;
  updateDeliveryDriver(id: string, data: any): Promise<any>;
  getDeliveryDriverById(id: string): Promise<any | undefined>;
  getDeliveryDriverByEmail(email: string): Promise<any | undefined>;
  updateDriverLocation(driverId: string, location: string): Promise<any>;
  getDeliveryStats(period: string): Promise<any>;
  getDeliveryMetrics(period: string): Promise<any>;
  getAllDeliveries(): Promise<any[]>;
  getDeliveryReport(period: string, startDate?: string, endDate?: string): Promise<any>;
  getDeliveryReportComparison(period: string): Promise<any>;
  getDeliveryReportDetailed(startDate: string, endDate: string, driverFilter?: string, statusFilter?: string): Promise<any[]>;
  getDeliveryDriverStats(): Promise<any>;
  
  // Delivery routes operations
  getDeliveryRoutes(filters?: { status?: string; routeDate?: string | Date; dateFrom?: string; dateTo?: string; driverId?: string; savedOnly?: boolean }): Promise<any[]>;
  getDeliveryRoute(id: string): Promise<any | undefined>;
  createDeliveryRoute(route: any): Promise<any>;
  updateDeliveryRoute(id: string, route: any): Promise<any>;
  deleteDeliveryRoute(id: string): Promise<void>;
  createDeliveryRouteStop(stop: any): Promise<any>;
  getDeliveryRouteStops(routeId: string): Promise<any[]>;
  updateDeliveryRouteStop(id: string, stop: any): Promise<any>;
  countRoutesForDriverOnDate(driverId: string, date: Date): Promise<number>;
  saveRouteWithStops(route: any, stops: any[]): Promise<{ route: any; stops: any[] }>;
  updateBillingsStatus(billingIds: string[], newStage: string): Promise<void>;
  
  // Dashboard stats
  getDashboardStats(sellerId?: string): Promise<{
    todaySales: number;
    todayClients: number;
    overdueClients: number;
    conversionRate: number;
  }>;
  
  // Additional methods needed
  getSalesCardsByDayAndDate(sellerId: string, routeDay: string, startDate: Date, endDate: Date, limit?: number, offset?: number): Promise<SalesCardWithRelations[]>;
  getSalesCardsByDateRange(sellerId: string | undefined, startDate: Date, endDate: Date, limit?: number, offset?: number): Promise<SalesCardWithRelations[]>;
  generateNextSalesCard(parentCardId: string): Promise<SalesCard | null>;
  updateAllCustomerCardsConfig(currentCardId: string, configUpdates: Partial<InsertSalesCard>): Promise<number>;
  updateFutureCardsConfig(currentCardId: string, configUpdates: Partial<InsertSalesCard>): Promise<number>;
  closeCardAndScheduleNext(cardId: string, status: 'completed' | 'no_sale' | 'failed', updateData?: Partial<InsertSalesCard>): Promise<{ closedCard: SalesCard; nextCard: SalesCard | null }>;
  
  // Location operations
  getLocations(): Promise<Location[]>;
  getLocation(id: string): Promise<Location | undefined>;
  createLocation(location: InsertLocation): Promise<Location>;
  updateLocation(id: string, location: Partial<InsertLocation>): Promise<Location>;
  deleteLocation(id: string): Promise<void>;
  getLocationByCpfCnpj(cpfCnpj: string): Promise<Location | undefined>;
  bulkCreateLocations(locations: InsertLocation[]): Promise<Location[]>;
  updateCustomerCoordinatesFromLocations(): Promise<{ updated: number; matched: number; total: number }>;
  
  // Sales Goals operations
  getSalesGoals(sellerId?: string, month?: number, year?: number): Promise<SalesGoal[]>;
  getSalesGoal(id: string): Promise<SalesGoal | undefined>;
  getSalesGoalBySeller(sellerId: string, month: number, year: number): Promise<SalesGoal | undefined>;
  createSalesGoal(goal: InsertSalesGoal): Promise<SalesGoal>;
  updateSalesGoal(id: string, goal: Partial<InsertSalesGoal>): Promise<SalesGoal>;
  deleteSalesGoal(id: string): Promise<void>;
  
  // Sales Metrics operations
  getSalesMetrics(sellerId?: string, month?: number, year?: number): Promise<any>;
  
  // Billing operations
  getBillings(sellerId?: string): Promise<Billing[]>;
  getBilling(id: string): Promise<Billing | undefined>;
  getBillingByOmieId(omieInvoiceId: string): Promise<Billing | undefined>;
  getBillingByInvoiceNumber(invoiceNumber: string): Promise<Billing | undefined>;
  createBilling(billing: InsertBilling): Promise<Billing>;
  updateBilling(id: string, billing: Partial<InsertBilling>): Promise<Billing>;
  deleteBilling(id: string): Promise<void>;
  resetAllBillings(): Promise<{ deleted: number }>;
  getBillingsWithFilters(filters: {
    sellerId?: string;
    startDate?: Date;
    endDate?: Date;
    customerDocument?: string;
    invoiceNumber?: string;
    cfop?: string;
    invoiceStage?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{ billings: Billing[]; total: number }>;
  getUniqueSellers(): Promise<Array<{seller_id: string; seller_name: string}>>;
  getBillingsStats(filters: {
    sellerId?: string;
    startDate?: Date;
    endDate?: Date;
    customerDocument?: string;
    invoiceNumber?: string;
    cfop?: string;
    invoiceStage?: string;
  }): Promise<{
    totalInvoices: number;
    totalValue: number;
    averageValue: number;
    paymentMethods: Record<string, { count: number; total: number }>;
  }>;
  upsertBilling(billing: Partial<InsertBilling> & { omieInvoiceId?: string }): Promise<Billing>;
  saveBillingIfValid(billing: Partial<InsertBilling> & { omieInvoiceId?: string }): Promise<{
    success: boolean;
    billing?: Billing;
    reason?: string;
    action?: 'created' | 'updated' | 'skipped';
  }>;
  markBillingsCancelledByOrderIds(omieOrderIds: string[]): Promise<number>;

  // Debito vencido por documento (fonte unica: receivables)
  getOverdueDebtByDocument(document: string): Promise<any | undefined>;

  // Billing stage operations
  getAllBillingsWithOrderId(): Promise<any[]>;

  // Lead operations
  getLeads(): Promise<Lead[]>;
  getLead(id: string): Promise<Lead | undefined>;
  createLead(lead: InsertLead): Promise<Lead>;
  updateLead(id: string, lead: Partial<InsertLead>): Promise<Lead>;
  deleteLead(id: string): Promise<void>;
  
  // Lead Visit operations
  getLeadVisits(leadId: string): Promise<LeadVisit[]>;
  createLeadVisit(visit: InsertLeadVisit): Promise<LeadVisit>;
  
  // Chat Agents operations
  getChatAgents(): Promise<ChatAgent[]>;
  createChatAgent(agent: InsertChatAgent): Promise<ChatAgent>;
  deleteChatAgent(id: string): Promise<void>;
  updateChatAgentStatus(id: string, status: string): Promise<ChatAgent>;
  updateChatAgentPresence(id: string, status: string): Promise<ChatAgent>;
  syncUsersAsAgents(): Promise<void>;
  closeInactiveConversations(): Promise<{ count: number; conversations: Array<{ id: string; customerPhone: string; customerName: string }> }>;
  getConversationsCountByAgent(): Promise<Array<{ agentId: string | null; agentName: string | null; count: number; conversations: ChatConversation[] }>>;
  transferConversation(conversationId: string, newAgentId: string): Promise<ChatConversation>;
  getChatAiSettings(): Promise<ChatAiSettings | null>;
  updateChatAiSettings(settings: Partial<InsertChatAiSettings>): Promise<ChatAiSettings>;
  
  // Chat Customers operations
  getChatCustomers(): Promise<ChatCustomer[]>;
  getChatCustomer(id: string): Promise<ChatCustomer | undefined>;
  createChatCustomer(customer: InsertChatCustomer): Promise<ChatCustomer>;
  updateChatCustomer(id: string, customer: UpdateChatCustomer): Promise<ChatCustomer>;
  
  // Chat Conversations operations
  getChatConversations(): Promise<ChatConversation[]>;
  getChatConversation(id: string): Promise<ChatConversation | undefined>;
  getChatConversationByPhone(phone: string): Promise<ChatConversation | undefined>;
  createChatConversation(conversation: InsertChatConversation): Promise<ChatConversation>;
  updateChatConversation(id: string, conversation: UpdateChatConversation): Promise<ChatConversation>;
  upsertChatConversation(conversation: InsertChatConversation): Promise<ChatConversation>;
  
  // Phone Mapping operations
  getPhoneMappingBySource(sourcePhone: string): Promise<{ canonicalPhone: string; alternativePhone: string } | undefined>;
  
  // Chat Messages operations
  getChatMessages(conversationId: string): Promise<ChatMessage[]>;
  getChatMessageByExternalId(externalId: string): Promise<ChatMessage | undefined>;
  createChatMessage(message: InsertChatMessage): Promise<ChatMessage>;
  
  // Chat Products operations
  getChatProducts(): Promise<ChatProduct[]>;
  createChatProduct(product: InsertChatProduct): Promise<ChatProduct>;
  updateChatProduct(id: string, product: Partial<InsertChatProduct>): Promise<ChatProduct>;
  
  // Chat Quick Messages operations
  getChatQuickMessages(): Promise<ChatQuickMessage[]>;
  getChatQuickMessage(id: string): Promise<ChatQuickMessage | undefined>;
  createChatQuickMessage(message: InsertChatQuickMessage): Promise<ChatQuickMessage>;
  updateChatQuickMessage(id: string, message: Partial<InsertChatQuickMessage>): Promise<ChatQuickMessage>;
  deleteChatQuickMessage(id: string): Promise<void>;
  
  // Chat Orders operations
  getChatOrders(): Promise<ChatOrder[]>;
  createChatOrder(order: InsertChatOrder): Promise<ChatOrder>;
  updateChatOrder(id: string, order: Partial<InsertChatOrder>): Promise<ChatOrder>;
  
  // Chat Deliveries operations
  getChatDeliveries(): Promise<ChatDelivery[]>;
  createChatDelivery(delivery: InsertChatDelivery): Promise<ChatDelivery>;
  updateChatDelivery(id: string, delivery: Partial<InsertChatDelivery>): Promise<ChatDelivery>;
  
  // Chat Reports operations
  createChatReport(report: InsertChatReport): Promise<ChatReport>;
  getChatReports(): Promise<ChatReport[]>;
  
  // Chat Audit Log operations
  createChatAuditLog(log: InsertChatAuditLog): Promise<ChatAuditLog>;
  
  // WhatsApp Analysis operations
  createWhatsappAnalysis(analysis: InsertWhatsappConversationAnalysis): Promise<WhatsappConversationAnalysis>;
  getWhatsappAnalyses(): Promise<WhatsappConversationAnalysis[]>;
  
  // Knowledge Base operations
  createKnowledgeBase(kb: InsertKnowledgeBase): Promise<KnowledgeBase>;
  getKnowledgeBase(): Promise<KnowledgeBase[]>;
  
  // Active Customers operations
  getActiveCustomers(): Promise<ActiveCustomer[]>;
  getActiveCustomersWithVisits(): Promise<ActiveCustomerWithVisits[]>;
  getActiveCustomer(id: string): Promise<ActiveCustomer | undefined>;
  getActiveCustomerByDocument(document: string): Promise<ActiveCustomer | undefined>;
  getActiveCustomerByDocumentAndInstance(document: string, omieInstanceId: string | null): Promise<ActiveCustomer | undefined>;
  createActiveCustomer(customer: InsertActiveCustomer): Promise<ActiveCustomer>;
  updateActiveCustomer(id: string, customer: Partial<InsertActiveCustomer>): Promise<ActiveCustomer>;
  deleteActiveCustomer(id: string): Promise<void>;
  bulkUpsertActiveCustomers(customers: InsertActiveCustomer[]): Promise<{ added: number; updated: number }>;
  deactivateRemovedCustomers(uploadId: string, currentDocuments: string[], scopedInstanceIds?: string[]): Promise<number>;
  getCustomerByDocument(document: string): Promise<Customer | undefined>;
  isCustomerInActiveList(customerId: string): Promise<boolean>;

  // Phonebook contacts operations
  getPhonebookContacts(filters?: { search?: string; customerId?: string }): Promise<PhonebookContact[]>;
  getPhonebookContact(id: string): Promise<PhonebookContact | undefined>;
  getPhonebookContactByPhone(phone: string): Promise<PhonebookContact | undefined>;
  createPhonebookContact(contact: InsertPhonebookContact): Promise<PhonebookContact>;
  updatePhonebookContact(id: string, contact: Partial<InsertPhonebookContact>): Promise<PhonebookContact>;
  deletePhonebookContact(id: string): Promise<void>;
  upsertPhonebookContactByPhone(contact: InsertPhonebookContact): Promise<PhonebookContact>;
  syncActiveCustomersToPhonebook(): Promise<{ synced: number; errors: number }>;
  getCustomerByPhone(phone: string): Promise<Customer | undefined>;
  
  // Virtual Attendance Stats operations
  logVirtualAttendance(conversationId: string, agentId: string, serviceDate: Date): Promise<void>;
  getVirtualAttendanceSummary(filters: { startDate: Date; endDate: Date; agentId?: string }): Promise<Array<{
    agentId: string;
    agentName: string;
    serviceDate: string;
    conversationCount: number;
  }>>;
  
  // Omie Instances operations (multi-tenant)
  getOmieInstances(): Promise<OmieInstance[]>;
  getOmieInstance(id: string): Promise<OmieInstance | undefined>;
  getOmieInstanceByName(name: string): Promise<OmieInstance | undefined>;
  getDefaultOmieInstance(): Promise<OmieInstance | undefined>;
  createOmieInstance(data: InsertOmieInstance): Promise<OmieInstance>;
  updateOmieInstance(id: string, data: Partial<InsertOmieInstance>): Promise<OmieInstance>;
  deleteOmieInstance(id: string): Promise<void>;
  setDefaultOmieInstance(id: string): Promise<OmieInstance>;

  // Fiscal Scenarios
  getFiscalScenarios(): Promise<FiscalScenario[]>;
  getFiscalScenario(id: string): Promise<FiscalScenario | undefined>;
  createFiscalScenario(data: InsertFiscalScenario): Promise<FiscalScenario>;
  updateFiscalScenario(id: string, data: Partial<InsertFiscalScenario>): Promise<FiscalScenario>;
  deleteFiscalScenario(id: string): Promise<void>;

  // Digital Certificates
  getDigitalCertificates(): Promise<DigitalCertificate[]>;
  getDigitalCertificate(id: string): Promise<DigitalCertificate | undefined>;
  createDigitalCertificate(data: InsertDigitalCertificate): Promise<DigitalCertificate>;
  updateDigitalCertificate(id: string, data: Partial<InsertDigitalCertificate>): Promise<DigitalCertificate>;
  deleteDigitalCertificate(id: string): Promise<void>;

  // Fiscal Invoices
  getFiscalInvoices(filters?: { status?: string; customerId?: string; environment?: string }): Promise<FiscalInvoice[]>;
  getFiscalInvoice(id: string): Promise<FiscalInvoice | undefined>;
  getNextInvoiceNumber(series?: string, issuerCnpj?: string): Promise<number>;
  createFiscalInvoice(data: InsertFiscalInvoice): Promise<FiscalInvoice>;
  createFiscalInvoiceAtomic(data: InsertFiscalInvoice, series?: string, issuerCnpj?: string): Promise<FiscalInvoice>;
  getFiscalInvoiceByAccessKey(accessKey: string): Promise<FiscalInvoice | undefined>;
  updateFiscalInvoice(id: string, data: Partial<InsertFiscalInvoice>): Promise<FiscalInvoice>;
  deleteFiscalInvoice(id: string): Promise<void>;

  // Fiscal Invoice Items
  getFiscalInvoiceItems(invoiceId: string): Promise<FiscalInvoiceItem[]>;
  createFiscalInvoiceItem(data: InsertFiscalInvoiceItem): Promise<FiscalInvoiceItem>;
  updateFiscalInvoiceItem(id: string, data: Partial<InsertFiscalInvoiceItem>): Promise<FiscalInvoiceItem>;
  deleteFiscalInvoiceItem(id: string): Promise<void>;
  deleteFiscalInvoiceItems(invoiceId: string): Promise<void>;

  // Fiscal Invoice Events
  getFiscalInvoiceEvents(invoiceId: string): Promise<FiscalInvoiceEvent[]>;
  createFiscalInvoiceEvent(data: InsertFiscalInvoiceEvent): Promise<FiscalInvoiceEvent>;

  // Fiscal Backups
  getFiscalBackups(filters?: { backupType?: string; referenceId?: string }): Promise<FiscalBackup[]>;
  createFiscalBackup(data: InsertFiscalBackup): Promise<FiscalBackup>;

  // Inventory Lots
  getInventoryLots(filters?: { productId?: string; instanceId?: string; stockType?: string; isActive?: boolean }): Promise<InventoryLot[]>;
  getInventoryLot(id: string): Promise<InventoryLot | undefined>;
  createInventoryLot(data: InsertInventoryLot): Promise<InventoryLot>;
  updateInventoryLot(id: string, data: Partial<InsertInventoryLot>): Promise<InventoryLot>;
  deleteInventoryLot(id: string): Promise<void>;

  // Inventory Movements
  getInventoryMovements(filters?: { lotId?: string; productId?: string; instanceId?: string; sourceType?: string; sourceId?: string }): Promise<InventoryMovement[]>;
  createInventoryMovement(data: InsertInventoryMovement): Promise<InventoryMovement>;

  // Billing Pipeline
  getBillingPipelineItems(filters?: { stage?: string; ativosApenas?: boolean; dias?: number }): Promise<BillingPipeline[]>;
  getBillingPipelineItem(id: string): Promise<BillingPipeline | undefined>;
  createBillingPipelineItem(data: InsertBillingPipeline): Promise<BillingPipeline>;
  updateBillingPipelineItem(id: string, data: Partial<InsertBillingPipeline>): Promise<BillingPipeline>;
  deleteBillingPipelineItem(id: string): Promise<void>;
  hardRemoveBillingPipelineItem(id: string): Promise<void>;

  // Financial Module - Chart of Accounts
  getChartOfAccounts(instanceId?: string): Promise<ChartOfAccount[]>;
  getChartOfAccount(id: string): Promise<ChartOfAccount | undefined>;
  createChartOfAccount(data: InsertChartOfAccount): Promise<ChartOfAccount>;
  updateChartOfAccount(id: string, data: Partial<InsertChartOfAccount>): Promise<ChartOfAccount>;
  deleteChartOfAccount(id: string): Promise<void>;

  // Financial Module - Financial Accounts
  getFinancialAccounts(instanceId?: string): Promise<FinancialAccount[]>;
  getFinancialAccount(id: string): Promise<FinancialAccount | undefined>;
  createFinancialAccount(data: InsertFinancialAccount): Promise<FinancialAccount>;
  updateFinancialAccount(id: string, data: Partial<InsertFinancialAccount>): Promise<FinancialAccount>;
  deleteFinancialAccount(id: string): Promise<void>;

  // Financial Module - Account Movements (immutable)
  getAccountMovements(accountId: string, filters?: { startDate?: Date; endDate?: Date; limit?: number; offset?: number }): Promise<AccountMovement[]>;
  createAccountMovement(data: InsertAccountMovement): Promise<AccountMovement>;

  // Financial Module - PIX Charges
  getPixCharges(filters?: { financialAccountId?: string; status?: string; instanceId?: string; receivableId?: string; startDate?: Date; endDate?: Date }): Promise<PixCharge[]>;
  getPixCharge(id: string): Promise<PixCharge | undefined>;
  getPixChargeByTxid(txid: string): Promise<PixCharge | undefined>;
  createPixCharge(data: InsertPixCharge): Promise<PixCharge>;
  updatePixCharge(id: string, data: Partial<InsertPixCharge>): Promise<PixCharge>;

  // Financial Module - Receivables
  getReceivables(filters?: { excludePdd?: boolean; customerId?: string; status?: string; instanceId?: string; startDate?: Date; endDate?: Date; dueDateStart?: Date; dueDateEnd?: Date; paymentMethod?: string; chartAccountId?: string }): Promise<Receivable[]>;
  getReceivable(id: string): Promise<Receivable | undefined>;
  createReceivable(data: InsertReceivable): Promise<Receivable>;
  updateReceivable(id: string, data: Partial<InsertReceivable>): Promise<Receivable>;
  deleteReceivable(id: string, deletedBy?: string | null): Promise<void>;
  restoreReceivable(id: string): Promise<Receivable | undefined>;
  getDeletedReceivables(): Promise<Receivable[]>;
  
  // Financial Module - Receivable Payments
  getReceivablePayments(receivableId: string): Promise<ReceivablePayment[]>;
  createReceivablePayment(data: InsertReceivablePayment): Promise<ReceivablePayment>;

  // Financial Module - Payables
  getPayables(filters?: { supplierDocument?: string; status?: string; instanceId?: string; startDate?: Date; endDate?: Date; dueDateStart?: Date; dueDateEnd?: Date; source?: string; chartAccountId?: string }): Promise<Payable[]>;
  getPayable(id: string): Promise<Payable | undefined>;
  createPayable(data: InsertPayable): Promise<Payable>;
  updatePayable(id: string, data: Partial<InsertPayable>): Promise<Payable>;
  deletePayable(id: string, deletedBy?: string | null): Promise<void>;
  restorePayable(id: string): Promise<Payable | undefined>;
  getDeletedPayables(): Promise<Payable[]>;

  // Financial Module - Payable Payments
  getPayablePayments(payableId: string): Promise<PayablePayment[]>;
  createPayablePayment(data: InsertPayablePayment): Promise<PayablePayment>;

  // Financial Module - SPED
  getSpedExports(instanceId?: string): Promise<SpedExport[]>;
  createSpedExport(data: InsertSpedExport): Promise<SpedExport>;
}

// === "JA COMPROU NO CICLO" ============================================
// Um cliente que ja teve VENDA real dentro da janela do
// ciclo vigente (ate o dia ANTERIOR a data da rota) NAO deve cair na Rota do Dia.
// Regra pedida (set/2026): vale p/ TODAS as periodicidades; conta so pedido de
// VENDA real (billing_pipeline operation_type='venda' com valor > 0) e faturamento/
// NF (billings nao cancelada, valor > 0). Troca/Amostra/Transferencia NAO contam.
// Janela por periodicidade (mesma logica de ciclo da repescagem): mensal = mes
// calendario; quinzenal = quinzena (seg->sex da 2a semana); semanal = semana seg-sex.
// Venda NA PROPRIA data da rota (pedido do dia) NAO tira o cliente — senao ele
// sumiria da rota no meio do atendimento.
export function cycleWindowFor(routeDateStr: string, periodicity: string): { start: string; end: string } {
  const p = String(periodicity || 'semanal').toLowerCase();
  const mkUTC = (s: string) => new Date(s + 'T12:00:00Z');
  const isoD = (dt: Date) => dt.toISOString().slice(0, 10);
  const dt = mkUTC(routeDateStr);
  if (p.indexOf('mens') >= 0 || p.indexOf('bime') >= 0) {
    const start = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), 1));
    const end = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0));
    return { start: isoD(start), end: isoD(end) };
  }
  const dow = dt.getUTCDay();
  const monShift = (dow === 0 ? -6 : 1 - dow);
  const mon = new Date(dt); mon.setUTCDate(dt.getUTCDate() + monShift);
  let endOffset = 4; // sexta da mesma semana
  if (p.indexOf('quinz') >= 0) endOffset = 11; // sexta da 2a semana (quinzena)
  const end = new Date(mon); end.setUTCDate(mon.getUTCDate() + endOffset);
  return { start: isoD(mon), end: isoD(end) };
}

// 📌 Visitas FORÇADAS do dia (visit_agenda.forcada, ex.: "não positivados do mês"): o admin
// mandou o cliente para a rota de propósito, então o filtro JÁ-COMPROU-NO-CICLO não o tira.
async function forcadasDoDia(dateStr: string): Promise<Set<string>> {
  const out = new Set<string>();
  try {
    const r: any = await db.execute(sql`SELECT DISTINCT customer_id FROM visit_agenda
      WHERE scheduled_date::date = ${dateStr}::date AND COALESCE(forcada, '') <> ''
        AND COALESCE(visit_status, 'pending') <> 'cancelled'`);
    for (const x of ((r.rows || r) as any[])) if (x.customer_id) out.add(String(x.customer_id));
  } catch { /* coluna ainda não existe */ }
  return out;
}

/**
 * 🔒 QUARENTENA (out/2026, regra do Flávio): cliente com Data de Início do Fornecimento
 * FUTURA não entra na positivação — nem na base da carteira (denominador), nem como
 * positivado — antes dessa data. refDate = 'YYYY-MM-DD' (hoje BRT; para meses passados,
 * o último dia do mês). A data de início é gravada à meia-noite UTC, então a parte de
 * data do ISO é o dia do calendário (mesmo critério da agenda forçada).
 */
export function emQuarentenaNaData(serviceStartDate: any, refDate: string): boolean {
  if (!serviceStartDate) return false;
  const d = new Date(serviceStartDate);
  if (isNaN(d.getTime())) return false;
  return d.toISOString().slice(0, 10) > refDate;
}

export async function customersBoughtInCycle(
  rows: Array<{ id: string; periodicity: string | null; omieClientCode?: string | null }>,
  routeDateStr: string,
): Promise<Set<string>> {
  const bought = new Set<string>();
  if (!rows || rows.length === 0) return bought;
  // Limite superior = DIA ANTERIOR a data da rota (venda do proprio dia nao conta).
  const prevDay = (() => { const d = new Date(routeDateStr + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
  const winById = new Map<string, { start: string; end: string }>();
  let minStart = prevDay;
  for (const r of rows) {
    const w = cycleWindowFor(routeDateStr, r.periodicity || 'semanal');
    winById.set(r.id, w);
    if (w.start < minStart) minStart = w.start;
  }
  if (minStart > prevDay) return bought; // ciclo comeca hoje/depois: nada a checar
  const ids = rows.map(r => r.id).filter(Boolean);
  // 1) Pedido de VENDA real (billing_pipeline) — por customer_id.
  try {
    const idsCsv = ids.join(',');
    const pres: any = await db.execute(sql`
      SELECT customer_id,
             COALESCE(scheduled_billing_date::date, (created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo')::date)::text AS d
      FROM billing_pipeline
      WHERE customer_id = ANY(string_to_array(${idsCsv}, ','))
        AND LOWER(COALESCE(NULLIF(operation_type, ''), 'venda')) = 'venda'
        AND COALESCE(CAST(sale_value AS NUMERIC), 0) > 0
        AND COALESCE(scheduled_billing_date::date, (created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo')::date) >= ${minStart}
        AND COALESCE(scheduled_billing_date::date, (created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo')::date) <= ${prevDay}`);
    for (const row of ((pres as any).rows || [])) {
      const cid = String(row.customer_id); const d = String(row.d);
      const w = winById.get(cid); if (w && d >= w.start && d <= w.end) bought.add(cid);
    }
  } catch (e) { console.warn('[bought-in-cycle][pipeline]', (e as any)?.message); }
  // 2) Faturamento/NF (billings) via codigo omie do cliente.
  try {
    const omieToId = new Map<string, string>();
    for (const r of rows) if (r.omieClientCode) omieToId.set(String(r.omieClientCode), r.id);
    const codes = Array.from(omieToId.keys());
    if (codes.length) {
      const codesCsv = codes.join(',');
      const bres: any = await db.execute(sql`
        SELECT omie_customer_code AS code, DATE(order_date)::text AS od, DATE(invoice_date)::text AS idt
        FROM billings
        WHERE omie_customer_code = ANY(string_to_array(${codesCsv}, ','))
          AND is_cancelled = false
          AND COALESCE(CAST(total_value AS NUMERIC), 0) > 0
          AND (
            (order_date IS NOT NULL AND DATE(order_date) >= ${minStart} AND DATE(order_date) <= ${prevDay})
            OR (invoice_date IS NOT NULL AND DATE(invoice_date) >= ${minStart} AND DATE(invoice_date) <= ${prevDay})
          )`);
      for (const row of ((bres as any).rows || [])) {
        const cid = omieToId.get(String(row.code)); if (!cid) continue;
        const w = winById.get(cid); if (!w) continue;
        for (const d of [row.od, row.idt]) { if (d && d >= w.start && d <= w.end) { bought.add(cid); break; } }
      }
    }
  } catch (e) { console.warn('[bought-in-cycle][billings]', (e as any)?.message); }
  return bought;
}

export class DatabaseStorage implements IStorage {
  // User operations
  async getUser(id: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.id, id));
    return user;
  }

  async getUserByEmail(email: string): Promise<User | undefined> {
    // Busca case-insensitive e tolerante a espaços: evita falha de login quando o
    // email é digitado com maiúsculas (autocapitalize de celular) ou espaços, e
    // também casa emails gravados com maiúsculas. Sem duplicidade por caixa no banco.
    const normalized = (email || "").trim().toLowerCase();
    const [user] = await db.select().from(users).where(sql`lower(${users.email}) = ${normalized}`);
    return user;
  }

  async getUserByOmieVendorCode(omieVendorCode: string): Promise<User | undefined> {
    // First try the legacy single-code field
    const [user] = await db.select().from(users).where(eq(users.omieVendorCode, omieVendorCode));
    if (user) return user;
    // Then search in the multi-instance JSON codes field
    const allUsers = await db.select().from(users).where(sql`omie_vendor_codes IS NOT NULL`);
    return allUsers.find(u => {
      if (u.omieVendorCodes && typeof u.omieVendorCodes === 'object') {
        return Object.values(u.omieVendorCodes as Record<string, string>).includes(omieVendorCode);
      }
      return false;
    });
  }

  async getUsers(): Promise<User[]> {
    return await db.select().from(users);
  }

  async createUser(userData: UpsertUser): Promise<User> {
    const [user] = await db.insert(users).values(userData).returning();
    return user;
  }

  async updateUser(id: string, userData: Partial<UpsertUser>): Promise<User> {
    const [user] = await db
      .update(users)
      .set({ ...userData, updatedAt: agora() })
      .where(eq(users.id, id))
      .returning();
    return user;
  }

  async updateUserPassword(id: string, hashedPassword: string): Promise<User> {
    const [user] = await db
      .update(users)
      .set({ password: hashedPassword, updatedAt: agora() })
      .where(eq(users.id, id))
      .returning();
    return user;
  }

  async deleteUser(id: string): Promise<void> {
    await db.delete(users).where(eq(users.id, id));
  }

  async upsertUser(userData: UpsertUser): Promise<User> {
    try {
      // First attempt: try to insert the user
      const [user] = await db
        .insert(users)
        .values(userData)
        .onConflictDoUpdate({
          target: users.email,
          set: {
            ...userData,
            updatedAt: agora(),
          },
        })
        .returning();
      return user;
    } catch (error: any) {
      // Handle any remaining conflicts (e.g., if both id and email conflict in different ways)
      console.error('Error in upsertUser:', error);
      
      // Try to find existing user by email and update it
      const existingUser = await this.getUserByEmail(userData.email!);
      if (existingUser) {
        return await this.updateUser(existingUser.id, userData);
      }
      
      // If no existing user found, try to find by id and update
      if (userData.id) {
        const existingUserById = await this.getUser(userData.id);
        if (existingUserById) {
          return await this.updateUser(userData.id, userData);
        }
      }
      
      // If all else fails, throw the original error
      throw error;
    }
  }

  // Route operations
  async getRoutes(): Promise<Route[]> {
    return await db.select().from(routes).where(eq(routes.isActive, true));
  }

  async getRoute(id: string): Promise<Route | undefined> {
    const [route] = await db.select().from(routes).where(eq(routes.id, id));
    return route;
  }

  async getRouteByName(name: string): Promise<Route | undefined> {
    const [route] = await db.select().from(routes).where(eq(routes.name, name));
    return route;
  }

  async createRoute(routeData: InsertRoute): Promise<Route> {
    const [route] = await db.insert(routes).values(routeData).returning();
    return route;
  }

  async updateRoute(id: string, routeData: Partial<InsertRoute>): Promise<Route> {
    const [route] = await db
      .update(routes)
      .set({ ...routeData, updatedAt: agora() })
      .where(eq(routes.id, id))
      .returning();
    return route;
  }

  async deleteRoute(id: string): Promise<void> {
    await db.update(routes).set({ isActive: false }).where(eq(routes.id, id));
  }

  async getRoutesBySellerId(sellerId: string): Promise<Route[]> {
    return await db
      .select()
      .from(routes)
      .where(and(eq(routes.sellerId, sellerId), eq(routes.isActive, true)));
  }

  // Customer operations
  async getCustomers(sellerId?: string, opts?: { incluirInativos?: boolean }): Promise<CustomerWithSeller[]> {
    const baseQuery = db
      .select()
      .from(customers)
      .leftJoin(users, eq(customers.sellerId, users.id));
    
    // 🔒 (E2-C, 06/set/2026) `customers.is_active` é a ÚNICA regra de "Cliente Ativo".
    // omie_status deixou de ter função (migração 2026-09-06_e2c consolidou os dois campos).
    // (E2-A, 05/set/2026) `incluirInativos`: a Gestão de Clientes precisa VER os inativos (badge
    // "Inativo", filtro "Inativo", Reativar). Desde 01/set (e57c8ffd) o filtro duplo escondia todos
    // os inativos da Gestão — "clientes desaparecidos". As demais telas continuam só com ativos.
    const whereConditions = opts?.incluirInativos
      ? []
      : [eq(customers.isActive, true)];
    if (sellerId) {
      whereConditions.push(eq(customers.sellerId, sellerId));
    }
    
    const query = whereConditions.length ? baseQuery.where(and(...whereConditions)) : baseQuery;
    
    const result = await query;
    
    if (result.length === 0) {
      return [];
    }
    
    // Extrair IDs dos clientes
    const customerIds = result.map(row => row.customers!.id);
    
    // E4 (06/set/2026): "positivado no mês" e "última venda" passaram a vir do
    // faturamento VIGENTE do 2.0 — billing_pipeline (customer_id, created_at, estágio
    // faturado ou posterior). A tabela `billings` é histórico do Omie (termina em
    // 22/jun/2026) e NÃO é mais lida aqui. `stage` é enum: comparado como texto.
    // Mês corrente por dia-calendário no fuso Brasil (created_at é instante UTC).
    let positivationMap = new Map<string, boolean>();
    let lastActivityMap = new Map<string, Date>();
    try {
      const agg: any = await db.execute(sql`
        SELECT bp.customer_id,
               MAX(bp.created_at) AS last_sale_at,
               BOOL_OR(
                 date_trunc('month', (bp.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo')
                 = date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo')
               ) AS positivado_mes
        FROM billing_pipeline bp
        WHERE bp.customer_id = ANY(string_to_array(${customerIds.join(',')}, ','))
          AND bp.stage::text IN ('faturado', 'impresso', 'aguardando_rota', 'em_rota', 'entregue')
          AND COALESCE(bp.sale_value, 0) > 0
        GROUP BY bp.customer_id
      `);
      for (const row of ((agg.rows || []) as any[])) {
        if (!row.customer_id) continue;
        positivationMap.set(String(row.customer_id), row.positivado_mes === true);
        if (row.last_sale_at) lastActivityMap.set(String(row.customer_id), new Date(row.last_sale_at));
      }
    } catch (e: any) {
      console.warn('[STORAGE] getCustomers: falha ao ler positivação/última venda do billing_pipeline:', e?.message);
    }
    
    // Montar resultado final
    const _hojeQuar = hojeBR();
    const customersWithExtendedInfo = result.map((row) => {
      const customerId = row.customers!.id;
      const lastActivityDate = lastActivityMap.get(customerId);
      // 🔒 Quarentena (início do fornecimento futuro) SEM compra no mês: fora da positivação até a
      // data de início. Se já comprou, conta normalmente como positivado.
      const _pos = positivationMap.get(customerId) || false;
      const _emQuarentena = !_pos && emQuarentenaNaData((row.customers as any)?.serviceStartDate, _hojeQuar);

      return {
        ...row.customers!,
        seller: row.users!,
        isPositivatedThisMonth: (_emQuarentena ? null : _pos) as any,
        emQuarentena: _emQuarentena,
        lastActivityStatus: 'none' as const,
        lastActivityDate: lastActivityDate?.toISOString() || null,
      };
    });
    
    return customersWithExtendedInfo;
  }

  async getAllCustomers(): Promise<Customer[]> {
    return await db.select().from(customers);
  }

  async getCustomer(id: string): Promise<CustomerWithSeller | undefined> {
    const [result] = await db
      .select()
      .from(customers)
      .leftJoin(users, eq(customers.sellerId, users.id))
      .where(eq(customers.id, id));
    
    if (!result) return undefined;
    
    return {
      ...result.customers,
      seller: result.users!,
    };
  }

  async getCustomerByCpf(cpf: string): Promise<Customer | undefined> {
    const [customer] = await db
      .select()
      .from(customers)
      .where(eq(customers.cpf, cpf));
    
    return customer;
  }

  async getCustomerByCnpj(cnpj: string): Promise<Customer | undefined> {
    const [customer] = await db
      .select()
      .from(customers)
      .where(eq(customers.cnpj, cnpj));
    
    return customer;
  }


  async createCustomer(customer: InsertCustomer): Promise<Customer> {
    // Cliente sem filial nasce na GYN (Flavio, 04/out/2026): pedido sem filial
    // saia pelo emitente GYN mas sem filial de estoque, e a trava do estoque em
    // uso o bloqueava. Filial explicita do cadastro continua valendo.
    if (!(customer as any).omieInstanceId) {
      try {
        const gyn = (await this.getOmieInstances()).find((i: any) => String(i?.name || '').toUpperCase().trim() === 'GYN');
        if (gyn) customer = { ...(customer as any), omieInstanceId: gyn.id };
      } catch (e: any) {
        console.warn('[CUSTOMER] nao resolveu a GYN para filial padrao:', e?.message);
      }
    }
    // 📞 nov/2026: rede de segurança do padrão de telefone para QUALQUER caminho que crie cliente
    // (telas já recusam com 400 antes; aqui sync/IA/integrações: corrige o formato ou deixa vazio).
    if ((customer as any).phone != null) customer = { ...(customer as any), phone: telefoneNoPadrao((customer as any).phone) };
    // 👤 dez/2026: pessoa física sem contato nasce com o 1º nome da pessoa como contato.
    { const _ct = contatoPadraoPF(customer); if (_ct) customer = { ...(customer as any), contact: _ct }; }
    const [newCustomer] = await db.insert(customers).values(customer as any).returning();
    return newCustomer;
  }

  async updateCustomer(id: string, customer: Partial<InsertCustomer>): Promise<Customer> {
    // Guarda o vendedor ANTERIOR só quando o patch mexe em sellerId (para detectar rezoneamento).
    let prevSellerId: string | undefined;
    if (customer.sellerId !== undefined) {
      const prev = await db.select({ sellerId: customers.sellerId }).from(customers).where(eq(customers.id, id));
      prevSellerId = (prev[0]?.sellerId ?? undefined) as any;
    }

    // (E2-E, 06/set/2026) Invariante: inativo sempre com inactivated_at (CHECK no banco);
    // reativado limpa a data. Vale para qualquer caminho que passe por aqui (PATCH/PUT/IA).
    const extra: any = {};
    // 📞 nov/2026: mesma rede de segurança do telefone na atualização.
    if ((customer as any).phone != null) extra.phone = telefoneNoPadrao((customer as any).phone);
    if ((customer as any).isActive === false && !(customer as any).inactivatedAt) extra.inactivatedAt = agora();
    if ((customer as any).isActive === true) extra.inactivatedAt = null;

    const [updatedCustomer] = await db
      .update(customers)
      .set({ ...customer, ...extra, updatedAt: agora() })
      .where(eq(customers.id, id))
      .returning();

    // 👤 dez/2026: pessoa física que ficou sem contato recebe o 1º nome da pessoa (vai pro histórico).
    if (updatedCustomer) { const _ct = await garantirContatoPF(updatedCustomer, 'auto-contato-pf'); if (_ct) (updatedCustomer as any).contact = _ct; }

    // 🚫 Marcou como FORNECEDOR/COLABORADOR? Some da rota já — remove as visitas FUTURAS pendentes
    // (não toca em visitas passadas/realizadas). Assim o cadastro fica em Clientes Ativos com a tag,
    // mas não aparece mais na Rota do Dia nem na agenda.
    if (customer.isColaborador === true || customer.isSupplier === true) {
      try {
        const hoje = new Date(); hoje.setUTCHours(0, 0, 0, 0);
        await db.delete(visitAgenda).where(and(
          eq(visitAgenda.customerId, id),
          eq(visitAgenda.visitStatus, 'pending'),
          gte(visitAgenda.scheduledDate, hoje),
        ));
      } catch (e: any) {
        console.warn('updateCustomer: falha ao limpar agenda de fornecedor/colaborador:', e?.message);
      }
    }

    // 🔁 REZONEAMENTO: se o vendedor MUDOU, a agenda PENDENTE acompanha o novo dono.
    // Sem isso, as linhas antigas de visit_agenda ficavam com o seller_id anterior e o cliente
    // continuava aparecendo na rota do vendedor ANTIGO (e sumia da do NOVO até a próxima regen).
    if (
      customer.sellerId !== undefined &&
      updatedCustomer?.sellerId &&
      prevSellerId &&
      prevSellerId !== updatedCustomer.sellerId
    ) {
      try {
        await db
          .update(visitAgenda)
          .set({ sellerId: updatedCustomer.sellerId, updatedAt: agora() })
          .where(and(eq(visitAgenda.customerId, id), eq(visitAgenda.visitStatus, 'pending')));
        console.log(`🔁 [REZONEAMENTO] Agenda pendente de ${id} movida de ${prevSellerId} → ${updatedCustomer.sellerId}`);
      } catch (e: any) {
        console.warn('updateCustomer: falha ao propagar sellerId para visit_agenda:', e?.message);
      }
    }

    return updatedCustomer;
  }

  async bulkUpdateAllCustomersTimeSlots(): Promise<{ updated: number; total: number }> {
    // Horários padrão: segunda-sexta 08:00-18:00
    const weekdaySlots = ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00'];
    // Dias de recebimento: segunda a sexta
    const receivingDays = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex'];
    
    // Buscar todos os clientes
    const allCustomers = await db.select().from(customers);
    const total = allCustomers.length;
    
    // Atualizar todos com os novos horários e dias de recebimento
    const result = await db
      .update(customers)
      .set({
        deliveryTimeSlots: weekdaySlots, // Seg-Sex 08:00-18:00
        deliverySaturdayTimeSlots: [], // Vazio para sábado
        receivingWeekdays: receivingDays, // Segunda-Sexta
        updatedAt: agora()
      })
      .returning({ id: customers.id });
    
    const updated = result.length;
    console.log(`✅ [BULK-UPDATE-TIME-SLOTS] Atualizados ${updated} de ${total} clientes com:`);
    console.log(`   - Horários (Seg-Sex): 08:00 a 18:00 (${weekdaySlots.length} slots)`);
    console.log(`   - Dias de recebimento: ${receivingDays.join(', ')}`);
    
    return { updated, total };
  }

  async inactivateCustomer(customerId: string, currentCardId: string): Promise<{ customer: Customer; deletedCards: number }> {
    // Get customer data first
    const [customerData] = await db
      .select()
      .from(customers)
      .where(eq(customers.id, customerId));
    
    if (!customerData) {
      throw new Error('Cliente não encontrado');
    }
    
    // Note: Omie API does not support inactivating clients programmatically
    // Users must inactivate clients manually in the Omie ERP interface
    if (customerData.omieClientCode) {
      console.log(`ℹ️ Cliente possui código Omie (${customerData.omieClientCode}). Inativação no Omie deve ser feita manualmente no ERP.`);
    }
    
    // 1. Update customer: set isActive = false and inactivatedAt = now
    const [inactivatedCustomer] = await db
      .update(customers)
      .set({
        isActive: false,
        inactivatedAt: agora(),
        updatedAt: agora()
      })
      .where(eq(customers.id, customerId))
      .returning();
    
    // 2. Also update activeCustomers table to remove from active list
    await db
      .update(activeCustomers)
      .set({ 
        isActive: false, 
        deactivatedAt: agora(),
        updatedAt: agora() 
      })
      .where(eq(activeCustomers.customerId, customerId));
    
    console.log(`✅ Cliente ${customerId} removido da lista de clientes ativos`);
    
    // 3. Delete all future pending sales cards for this customer, except the current one
    const today = dataCalendario(hojeBR());
    today.setHours(0, 0, 0, 0);
    
    const result = await db
      .delete(salesCards)
      .where(
        and(
          eq(salesCards.customerId, customerId),
          ne(salesCards.id, currentCardId),
          or(
            eq(salesCards.status, 'pending'),
            eq(salesCards.status, 'in_progress')
          ),
          gte(salesCards.scheduledDate, today),
          // 🛡️ BLINDAGEM (restaurada em 05/set/2026, E1): NUNCA apaga card com VENDA ou com
          //    PRODUTOS — é um PEDIDO REAL (hotsite/IA/vendedor), não um slot de agenda.
          sql`(${salesCards.saleValue} IS NULL OR ${salesCards.saleValue}::numeric = 0)`,
          sql`(${salesCards.products} IS NULL OR jsonb_typeof(${salesCards.products}) <> 'array' OR jsonb_array_length(${salesCards.products}) = 0)`,
        )
      )
      .returning();
    
    return {
      customer: inactivatedCustomer,
      deletedCards: result.length
    };
  }

  // Inativação em massa: mesma semântica da individual (isActive=false, sai da lista de
  // Clientes Ativos e apaga cards futuros pendentes), porém em lote e sem preservar card.
  async bulkInactivateCustomers(ids: string[]): Promise<{ processed: number; inactivated: number; alreadyInactive: number; deletedCards: number; inactivatedIds: string[] }> {
    if (!ids || ids.length === 0) return { processed: 0, inactivated: 0, alreadyInactive: 0, deletedCards: 0, inactivatedIds: [] };
    const today = dataCalendario(hojeBR());
    today.setHours(0, 0, 0, 0);

    // Quais estavam ATIVOS antes (para auditoria e contagem)
    const activeBefore = await db
      .select({ id: customers.id })
      .from(customers)
      .where(and(inArray(customers.id, ids), eq(customers.isActive, true)));
    const inactivatedIds = activeBefore.map((r) => r.id);

    // 1. customers.isActive = false
    await db
      .update(customers)
      .set({ isActive: false, inactivatedAt: agora(), updatedAt: agora() })
      .where(inArray(customers.id, ids));

    // 2. Remover da lista de Clientes Ativos (active_customers)
    await db
      .update(activeCustomers)
      .set({ isActive: false, deactivatedAt: agora(), updatedAt: agora() })
      .where(inArray(activeCustomers.customerId, ids));

    // 3. Apagar cards futuros pendentes/em andamento
    const del = await db
      .delete(salesCards)
      .where(
        and(
          inArray(salesCards.customerId, ids),
          or(eq(salesCards.status, 'pending'), eq(salesCards.status, 'in_progress')),
          gte(salesCards.scheduledDate, today),
          // 🛡️ BLINDAGEM (restaurada em 05/set/2026, E1): pedido real não é apagado.
          sql`(${salesCards.saleValue} IS NULL OR ${salesCards.saleValue}::numeric = 0)`,
          sql`(${salesCards.products} IS NULL OR jsonb_typeof(${salesCards.products}) <> 'array' OR jsonb_array_length(${salesCards.products}) = 0)`,
        )
      )
      .returning();

    return {
      processed: ids.length,
      inactivated: inactivatedIds.length,
      alreadyInactive: ids.length - inactivatedIds.length,
      deletedCards: del.length,
      inactivatedIds,
    };
  }

  // Reativação em massa: inverso da inativação. Volta isActive=true,
  // limpa inactivatedAt e reabilita a linha em active_customers (se existir). NAO recria cards.
  async bulkReactivateCustomers(ids: string[]): Promise<{ processed: number; reactivated: number; alreadyActive: number; reactivatedIds: string[] }> {
    if (!ids || ids.length === 0) return { processed: 0, reactivated: 0, alreadyActive: 0, reactivatedIds: [] };

    // Quais estavam INATIVOS antes (para auditoria e contagem)
    const inactiveBefore = await db
      .select({ id: customers.id })
      .from(customers)
      .where(and(inArray(customers.id, ids), eq(customers.isActive, false)));
    const reactivatedIds = inactiveBefore.map((r) => r.id);

    // 1. customers: isActive=true, limpa inactivatedAt
    await db
      .update(customers)
      .set({ isActive: true, inactivatedAt: null, updatedAt: agora() })
      .where(inArray(customers.id, ids));

    // 2. Reabilita na lista de Clientes Ativos (inverso da inativacao); afeta so quem tinha linha
    await db
      .update(activeCustomers)
      .set({ isActive: true, deactivatedAt: null, updatedAt: agora() })
      .where(inArray(activeCustomers.customerId, ids));
    // 2b. (E2-A, 05/set/2026) Também por DOCUMENTO: linha da lista ligada a outro id (duplicado /
    // id renomeado) ou sem customer_id ficava inativa e o cliente reativado continuava fora da
    // Rota do Dia e do Mapa (que casam por documento). Religa ao cadastro reativado.
    for (const id of ids) {
      await db.execute(sql`
        UPDATE active_customers ac
        SET is_active = true, deactivated_at = null, updated_at = now(),
            customer_id = COALESCE(ac.customer_id, c.id), match_status = 'matched'
        FROM customers c
        WHERE c.id = ${id} AND ac.is_active = false
          AND regexp_replace(COALESCE(ac.document,''), '[^0-9]', '', 'g') <> ''
          AND regexp_replace(COALESCE(ac.document,''), '[^0-9]', '', 'g') = regexp_replace(COALESCE(c.cnpj, c.cpf, ''), '[^0-9]', '', 'g')`);
    }

    return {
      processed: ids.length,
      reactivated: reactivatedIds.length,
      alreadyActive: ids.length - reactivatedIds.length,
      reactivatedIds,
    };
  }

  async deleteCustomer(id: string): Promise<void> {
    // Exclusão = soft delete (E1, 05/set/2026). Antes só zerava os flags e NÃO gravava
    // inactivated_at nem tirava da lista de Clientes Ativos — o cliente "sumia" sem marca.
    // Agora tem a MESMA semântica da inativação: inactivated_at + sai da lista (por id e por
    // documento). NÃO apaga cards/pedidos. Nenhum dado é removido.
    const [c] = await db.select().from(customers).where(eq(customers.id, id));
    if (!c) return;
    await db.update(customers)
      .set({ isActive: false, inactivatedAt: agora(), updatedAt: agora() })
      .where(eq(customers.id, id));
    const doc = String((c as any).cnpj || (c as any).cpf || (c as any).document || '').replace(/\D/g, '');
    await db.execute(sql`
      UPDATE active_customers SET is_active = false, deactivated_at = now(), updated_at = now()
      WHERE is_active = true AND (customer_id = ${id}
        OR (${doc} <> '' AND regexp_replace(COALESCE(document,''), '[^0-9]', '', 'g') = ${doc}))`);
  }

  async getCustomersByRoute(route: string): Promise<Customer[]> {
    return await db
      .select()
      .from(customers)
      .where(and(eq(customers.route, route), eq(customers.isActive, true)));
  }

  async getCustomersByWeekday(weekday: string, sellerId?: string): Promise<Customer[]> {
    let whereConditions = and(
      eq(customers.isActive, true),
      sql`${customers.weekdays} LIKE ${`%${weekday}%`}`
    );
    
    if (sellerId) {
      whereConditions = and(
        eq(customers.isActive, true),
        eq(customers.sellerId, sellerId),
        sql`${customers.weekdays} LIKE ${`%${weekday}%`}`
      );
    }
    
    return await db
      .select()
      .from(customers)
      .where(whereConditions);
  }

  async getCustomersForDate(sellerId: string, date: Date): Promise<Customer[]> {
    // Janela por DIA CALENDARIO UTC (02/jul/2026): scheduled_date tem horarios mistos
    // (00:00Z sync do 1.0, 03:00Z seed generate-from-1-0, 08:00 gerador antigo) e todos
    // pertencem ao MESMO dia calendario. A janela BRT (fromZonedTime) jogava as visitas
    // de 00:00Z para o dia anterior (faltavam hoje / sobravam amanha).
    const dateStr = date.toISOString().split('T')[0];
    const startOfDay = new Date(dateStr + 'T00:00:00.000Z');
    const endOfDay = new Date(dateStr + 'T23:59:59.999Z');

    // OPÇÃO A (01/jul/2026): a ROTA DO DIA vem da AGENDA (visit_agenda), que é ancorada na
    // ÚLTIMA VISITA AGENDADA do 1.0 (via gerar-agendamentos). Cliente entra na rota do dia
    // quando tem visita PENDENTE agendada nesse dia. (Antes recalculava por last_sale_date.)
    const scheduled = await db
      .select({ customerId: visitAgenda.customerId })
      .from(visitAgenda)
      .where(
        and(
          eq(visitAgenda.visitStatus, 'pending'),
          gte(visitAgenda.scheduledDate, startOfDay),
          lte(visitAgenda.scheduledDate, endOfDay)
        )
      );
    const scheduledIds = Array.from(new Set(scheduled.map(sv => sv.customerId).filter(Boolean)));
    if (scheduledIds.length === 0) {
      console.log(`📅 getCustomersForDate: 0 visitas agendadas em ${dateStr} (vendedor ${sellerId})`);
      return [];
    }
    // Restringe aos clientes ATIVOS desse vendedor, com coordenadas (necessário p/ otimização).
    const custs = await db
      .select()
      .from(customers)
      .where(
        and(
          inArray(customers.id, scheduledIds),
          eq(customers.sellerId, sellerId),
          eq(customers.isActive, true), // cliente desativado no cadastro nao entra na rota (02/jul/2026)
          // 🗓️ NÃO entra na rota antes da DATA DE INÍCIO DO FORNECIMENTO (service_start_date).
          // A agenda podia ter datas anteriores ao início (cadência ancorada antes do começo),
          // fazendo o cliente aparecer na rota antes de começar a ser atendido. (31/jul/2026)
          sql`(${customers.serviceStartDate} IS NULL OR ${customers.serviceStartDate} <= ${endOfDay})`,
          sql`(${customers.isSupplier} IS NOT TRUE)`,
          // 🚫 LEADS não entram na rota como cliente presencial — só aparecem pela DATA do próximo
          // contato (reconcile de leads). Um registro isLead com agenda de periodicidade vazava aqui.
          sql`(${customers.isLead} IS NOT TRUE)`,
          isNotNull(customers.latitude),
          isNotNull(customers.longitude)
        )
      );
    // [JA-COMPROU-NO-CICLO] (set/2026): remove da rota quem ja teve VENDA real na
    // janela do ciclo vigente (ate ontem). Vale p/ todas as periodicidades. Assim um
    // cliente mensal que ja comprou no mes nao reaparece na rota de outro dia do mes.
    try {
      if (custs.length > 0) {
        const boughtSet = await customersBoughtInCycle(
          custs.map((c: any) => ({ id: c.id, periodicity: (c as any).visitPeriodicity, omieClientCode: (c as any).omieClientCode })),
          dateStr,
        );
        if (boughtSet.size > 0) {
          for (const fid of await forcadasDoDia(dateStr)) boughtSet.delete(fid);
          const filtered = custs.filter((c: any) => !boughtSet.has(c.id));
          console.log(`[JA-COMPROU] getCustomersForDate: ${custs.length - filtered.length} cliente(s) ja compraram no ciclo - fora da rota ${dateStr} (restam ${filtered.length})`);
          return filtered;
        }
      }
    } catch (e) { console.warn('⚠️ getCustomersForDate: filtro ja-comprou-no-ciclo falhou (mantendo todos):', (e as any)?.message); }
    console.log(`✅ getCustomersForDate: ${custs.length} clientes com visita agendada em ${dateStr} para vendedor ${sellerId}`);
    return custs;
  }

  // NOVA FUNÇÃO: Buscar clientes das visitas planejadas (visitAgenda) 
  // CRUZANDO COM active_customers para usar APENAS clientes da planilha importada
  // IMPORTANTE: Respeita o limite de 3 PRÓXIMAS VISITAS por cliente
  // Buscar clientes com visitas virtuais marcadas na visitAgenda para uma data específica
  async getCustomersWithVirtualVisitsOnDate(sellerId: string, date: Date): Promise<Customer[]> {
    try {
      const dateStr = date.toISOString().split('T')[0];
      const startOfDay = new Date(`${dateStr}T00:00:00.000Z`);
      const endOfDay = new Date(`${dateStr}T23:59:59.999Z`);
      
      // Buscar visitas marcadas como virtuais para esta data
      const virtualVisits = await db.select({
        customerId: visitAgenda.customerId
      })
      .from(visitAgenda)
      .where(
        and(
          gte(visitAgenda.scheduledDate, startOfDay),
          lte(visitAgenda.scheduledDate, endOfDay),
          eq(visitAgenda.sellerId, sellerId),
          eq(visitAgenda.isVirtual, true),
          // 🎌 Visita cancelada (ex.: pulada por feriado) não entra na rota.
          sql`COALESCE(${visitAgenda.visitStatus}, 'pending') <> 'cancelled'`
        )
      );
      
      if (virtualVisits.length === 0) return [];

      const customerIds = [...new Set(virtualVisits.map(v => v.customerId).filter(Boolean))];
      if (customerIds.length === 0) return [];

      // 🔒 RECONFERE O DONO ATUAL do cliente (customers.seller_id = sellerId) além do ativo/omie.
      // Sem isso, uma linha ANTIGA de visit_agenda (com seller_id desatualizado após rezoneamento)
      // fazia o cliente de OUTRA carteira aparecer na rota deste vendedor. O caminho presencial
      // (getCustomersForDate) já faz essa reconferência; aqui faltava. (29/jul/2026)
      const _vcusts = await db.select().from(customers).where(
        and(
          inArray(customers.id, customerIds),
          eq(customers.sellerId, sellerId),
          eq(customers.isActive, true),
          // 🗓️ Mesmo guard do presencial: não entra na rota antes da DATA DE INÍCIO
          // DO FORNECIMENTO (service_start_date). (31/jul/2026)
          sql`(${customers.serviceStartDate} IS NULL OR ${customers.serviceStartDate} <= ${endOfDay})`,
          // 🛡️ TRAVA DE CLIENTES ATIVOS (21/ago/2026): o caminho VIRTUAL não reconferia a lista
          // "Clientes Ativos" (active_customers), então um cliente virtual DESATIVADO na lista
          // continuava aparecendo na rota — enquanto o presencial já era filtrado. Aplica a MESMA
          // regra do caminho presencial: mantém quem NÃO está na lista (não importado) e quem tem
          // membership ATIVA; exclui só quem está na lista e sem nenhuma linha ativa. Casa por
          // customer_id OU por documento normalizado (só dígitos de cnpj/cpf).
          sql`(
            NOT EXISTS (
              SELECT 1 FROM active_customers ac
              WHERE ac.customer_id = ${customers.id}
                 OR (ac.document <> '' AND ac.document = regexp_replace(COALESCE(${customers.cnpj}, ${customers.cpf}, ''), '[^0-9]', '', 'g'))
            )
            OR EXISTS (
              SELECT 1 FROM active_customers ac
              WHERE ac.is_active = true
                AND (ac.customer_id = ${customers.id}
                  OR (ac.document <> '' AND ac.document = regexp_replace(COALESCE(${customers.cnpj}, ${customers.cpf}, ''), '[^0-9]', '', 'g')))
            )
          )`
        )
      );
      // [JA-COMPROU-NO-CICLO] tambem no caminho VIRTUAL (set/2026): cliente virtual que ja
      // teve VENDA real no ciclo vigente (ate ontem) nao aparece na rota do dia. Mesma regra do presencial.
      try {
        if (_vcusts.length > 0) {
          const boughtSet = await customersBoughtInCycle(_vcusts.map((c: any) => ({ id: c.id, periodicity: (c as any).visitPeriodicity, omieClientCode: (c as any).omieClientCode })), dateStr);
          if (boughtSet.size > 0) {
            for (const fid of await forcadasDoDia(dateStr)) boughtSet.delete(fid);
            return _vcusts.filter((c: any) => !boughtSet.has(c.id));
          }
        }
      } catch (e) { console.warn('[virtual ja-comprou-no-ciclo] falhou (mantendo todos):', (e as any)?.message); }
      return _vcusts;
    } catch (error: any) {
      console.warn(`⚠️ Erro em getCustomersWithVirtualVisitsOnDate:`, error.message);
      return [];
    }
  }

  async getCustomersFromPlannedVisits(sellerId: string, date: Date): Promise<Customer[]> {
    try {
      const dateStr = date.toISOString().split('T')[0];
      const startOfDay = new Date(`${dateStr}T00:00:00.000Z`);
      const endOfDay = new Date(`${dateStr}T23:59:59.999Z`);
      
      console.log(`📅 getCustomersFromPlannedVisits: Buscando visitas para ${dateStr} do vendedor ${sellerId}`);
      
      // 1. Buscar IDs de clientes ativos (da planilha de Clientes Ativos)
      const activeCustomersList = await db
        .select({ customerId: activeCustomers.customerId })
        .from(activeCustomers)
        .where(
          and(
            eq(activeCustomers.isActive, true),
            isNotNull(activeCustomers.customerId)
          )
        );
      
      const activeCustomerIds = activeCustomersList
        .map(ac => ac.customerId)
        .filter((id): id is string => id !== null);
      
      console.log(`   📋 ${activeCustomerIds.length} clientes na lista de Clientes Ativos`);
      
      if (activeCustomerIds.length === 0) {
        console.log(`   ⚠️ Nenhum cliente ativo encontrado, retornando vazio`);
        return [];
      }
      
      // 2. Buscar TODAS as próximas visitas (sem limit global) e filtrar por cliente
      const today = dataCalendario(hojeBR());
      today.setHours(0, 0, 0, 0);
      
      const allUpcomingVisits = await db
        .select({
          customerId: visitAgenda.customerId,
          scheduledDate: visitAgenda.scheduledDate,
          visitStatus: visitAgenda.visitStatus,
          isVirtual: visitAgenda.isVirtual
        })
        .from(visitAgenda)
        .where(
          and(
            gte(visitAgenda.scheduledDate, today),
            inArray(visitAgenda.customerId, activeCustomerIds),
            eq(visitAgenda.sellerId, sellerId),
            or(
              eq(visitAgenda.visitStatus, 'pending'),
              eq(visitAgenda.visitStatus, 'scheduled')
            )
          )
        )
        .orderBy(asc(visitAgenda.scheduledDate));
      
      // 3. Agrupar por cliente e manter apenas as 3 PRIMEIRAS visitas
      const nextThreeVisitsMap = new Map<string, Array<{
        customerId: string;
        scheduledDate: Date;
        visitStatus: string;
        isVirtual: boolean;
      }>>();
      
      for (const visit of allUpcomingVisits) {
        if (!nextThreeVisitsMap.has(visit.customerId)) {
          nextThreeVisitsMap.set(visit.customerId, []);
        }
        const visits = nextThreeVisitsMap.get(visit.customerId)!;
        if (visits.length < 3) {
          visits.push(visit);
        }
      }
      
      // 4. Filtrar apenas visitas na data alvo E que estão entre as próximas 3 visitas
      const plannedVisits = allUpcomingVisits.filter(visit => {
        const dateStrVisit = visit.scheduledDate.toISOString().split('T')[0];
        const nextThree = nextThreeVisitsMap.get(visit.customerId) || [];
        return dateStrVisit === dateStr && nextThree.some(v => v.scheduledDate.toISOString().split('T')[0] === dateStr);
      });
      
      console.log(`   📋 Encontradas ${plannedVisits.length} visitas planejadas na agenda (entre próximas 3 visitas de cada cliente)`);
      
      if (plannedVisits.length === 0) {
        return [];
      }
      
      // Contar virtuais e presenciais
      const virtualCount = plannedVisits.filter(v => v.isVirtual).length;
      const physicalCount = plannedVisits.length - virtualCount;
      console.log(`   📊 ${physicalCount} presenciais + ${virtualCount} virtuais = ${plannedVisits.length} total`);
      
      // 5. Buscar os clientes correspondentes às visitas
      const customerIds = [...new Set(plannedVisits.map(v => v.customerId))];
      
      const customersData = await db
        .select()
        .from(customers)
        .where(
          and(
            inArray(customers.id, customerIds),
            eq(customers.sellerId, sellerId),
            eq(customers.isActive, true)
          )
        );
      
      console.log(`   ✅ ${customersData.length} clientes encontrados para as visitas planejadas`);
      
      return customersData;
    } catch (error: any) {
      console.error(`❌ Erro em getCustomersFromPlannedVisits:`, error.message);
      return [];
    }
  }

  // Product operations
  // PERF (11/out/2026): a lista de produtos NAO traz mais as imagens em base64 —
  // `images` (51 MB) e `image_url` (27 MB) faziam o GET /api/products pesar 80 MB
  // e levar ~50 s em toda tela que monta o catalogo (pipeline, SaleEditModal...).
  // As imagens passam a ser servidas por rota propria (/api/products/:id/image e
  // /images/:n) com cache; aqui vai so' a URL. Quem precisa do binario (upload,
  // remocao, LIO) usa getProduct(id), que continua trazendo a linha inteira.
  async getProducts(): Promise<Product[]> {
    const { images: _imgs, imageUrl: _url, ...cols } = getTableColumns(products);
    const rows = await db.select({
      ...cols,
      _hasImage: sql<boolean>`(${products.imageUrl} IS NOT NULL AND ${products.imageUrl} <> '')`,
      _imagesCount: sql<number>`COALESCE(array_length(${products.images}, 1), 0)`,
    }).from(products).where(eq(products.isActive, true));
    return (rows as any[]).map((r) => {
      const { _hasImage, _imagesCount, ...rest } = r;
      const n = Number(_imagesCount) || 0;
      return {
        ...rest,
        imageUrl: _hasImage ? `/api/products/${r.id}/image` : null,
        images: Array.from({ length: n }, (_, i) => `/api/products/${r.id}/images/${i}`),
      } as Product;
    });
  }

  async getProduct(id: string): Promise<Product | undefined> {
    const [product] = await db.select().from(products).where(eq(products.id, id));
    return product;
  }

  async getProductByOmieCode(omieCode: string): Promise<Product | undefined> {
    // Busca case-insensitive usando UPPER
    const [product] = await db
      .select()
      .from(products)
      .where(sql`UPPER(${products.omieCode}) = UPPER(${omieCode})`);
    return product;
  }

  async createProduct(product: InsertProduct): Promise<Product> {
    const [newProduct] = await db.insert(products).values(product).returning();
    return newProduct;
  }

  async updateProduct(id: string, product: Partial<InsertProduct>): Promise<Product> {
    const [updatedProduct] = await db
      .update(products)
      .set({ ...product, updatedAt: agora() })
      .where(eq(products.id, id))
      .returning();
    return updatedProduct;
  }

  async deleteProduct(id: string): Promise<void> {
    await db.update(products).set({ isActive: false }).where(eq(products.id, id));
  }

  // Product review operations
  async createProductReview(review: InsertProductReview): Promise<ProductReview> {
    const [newReview] = await db.insert(productReviews).values(review).returning();
    return newReview;
  }

  async getProductReviews(productId: string): Promise<ProductReview[]> {
    return db.select().from(productReviews).where(eq(productReviews.productId, productId));
  }

  async getAllProductReviews(): Promise<ProductReview[]> {
    return db.select().from(productReviews);
  }

  async updateProductReview(id: string, data: Partial<InsertProductReview>): Promise<ProductReview> {
    const [updatedReview] = await db
      .update(productReviews)
      .set(data)
      .where(eq(productReviews.id, id))
      .returning();
    return updatedReview;
  }

  async deleteProductReview(id: string): Promise<void> {
    await db.delete(productReviews).where(eq(productReviews.id, id));
  }

  // Sales card operations
  async getSalesCards(sellerId?: string, filters?: { routeDay?: string; status?: string }): Promise<SalesCardWithRelations[]> {
    let query = db
      .select()
      .from(salesCards)
      .leftJoin(customers, eq(salesCards.customerId, customers.id))
      .leftJoin(users, eq(salesCards.sellerId, users.id))
      .orderBy(desc(salesCards.scheduledDate));
    
    let conditions = [];
    
    if (sellerId) {
      // 🎯 CORREÇÃO 2025-11-27: Vendedores veem:
      // 1. Cards que eles criaram (salesCards.sellerId = sellerId) OU
      // 2. Cards de clientes atribuídos a eles (customers.sellerId = sellerId)
      // Isso garante visibilidade mesmo se cliente sem sellerId ou card histórico
      const sellerCardCondition = eq(salesCards.sellerId, sellerId);
      const customerSellerCondition = eq(customers.sellerId, sellerId);
      conditions.push(or(sellerCardCondition, customerSellerCondition));
    }
    
    if (filters?.routeDay) {
      conditions.push(sql`${salesCards.routeDay} = ${filters.routeDay}`);
    }
    
    if (filters?.status) {
      conditions.push(sql`${salesCards.status} = ${filters.status}`);
    }
    
    if (conditions.length > 0) {
      query = query.where(and(...conditions)) as any;
    }
    
    const result = await query;
    // Filtrar cards com customer ou seller inválido para evitar erros
    return result
      .filter(row => row.customers !== null && row.sales_cards !== null && row.sales_cards !== undefined)
      .map(row => ({
        ...(row.sales_cards || {}),
        customer: row.customers!,
        seller: row.users || null,
      }));
  }

  async getSalesCard(id: string): Promise<SalesCardWithRelations | undefined> {
    const [result] = await db
      .select()
      .from(salesCards)
      .leftJoin(customers, eq(salesCards.customerId, customers.id))
      .leftJoin(users, eq(salesCards.sellerId, users.id))
      .where(eq(salesCards.id, id));
    
    if (!result || !result.customers || !result.sales_cards) return undefined;
    
    return {
      ...(result.sales_cards || {}),
      customer: result.customers,
      seller: result.users || null,
    };
  }

  async createSalesCard(salesCard: InsertSalesCard): Promise<SalesCard> {
    // Derivar routeDay do scheduledDate se não for fornecido
    let processedSalesCard = { ...salesCard };

    // 🧹 Item sem quantidade nao entra no pedido (ver server/order-lines.ts).
    if (Array.isArray((processedSalesCard as any).products)) {
      (processedSalesCard as any).products = sanitizeOrderLines((processedSalesCard as any).products, 'createSalesCard').lines;
    }

    if (!processedSalesCard.routeDay && processedSalesCard.scheduledDate) {
      const scheduledDate = new Date(processedSalesCard.scheduledDate);
      const dayOfWeek = scheduledDate.getDay();
      const weekdayNames = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sab'];
      processedSalesCard.routeDay = weekdayNames[dayOfWeek];
    }
    
    // ATRIBUIÇÃO DO VENDEDOR AO PEDIDO: o vendedor do card é quem REGISTROU o pedido
    // (o vendedor logado que criou, ou o vendedor escolhido pelo admin no ato do
    // registro), e NÃO o vendedor de cadastro do cliente. Antes, esta rotina
    // SOBRESCREVIA sempre pelo vendedor do cadastro — o que atribuía o pedido ao
    // vendedor errado quando outro vendedor registrava a venda para o cliente.
    // Só caímos no vendedor do cadastro quando o sellerId informado está vazio,
    // é um placeholder (system/auto/reconcile/unknown-vendor/chatgpt-ai) ou não
    // corresponde a um usuário real (evita atribuir a um id inválido).
    if (processedSalesCard.customerId) {
      const customer = await this.getCustomer(processedSalesCard.customerId);

      if (customer && customer.sellerId) {
        const provided = String(processedSalesCard.sellerId || '').trim();
        const PLACEHOLDER_SELLERS = new Set(['', 'system', 'auto', 'reconcile', 'unknown-vendor', 'chatgpt-ai']);
        let keepRegistrador = false;
        if (provided && !PLACEHOLDER_SELLERS.has(provided.toLowerCase())) {
          try { keepRegistrador = !!(await this.getUser(provided)); } catch { keepRegistrador = false; }
        }
        if (!keepRegistrador && processedSalesCard.sellerId !== customer.sellerId) {
          console.log(`[createSalesCard] sellerId "${processedSalesCard.sellerId}" ausente/placeholder/inválido — usando vendedor do cadastro (${customer.sellerId}).`);
          processedSalesCard.sellerId = customer.sellerId;
        } else if (keepRegistrador && processedSalesCard.sellerId !== customer.sellerId) {
          console.log(`[createSalesCard] Pedido atribuído ao vendedor que registrou (${processedSalesCard.sellerId}), diferente do cadastro do cliente (${customer.sellerId}).`);
        }
      }
    }
    
    // VALIDAÇÃO CRÍTICA 2: Log de informação sobre weekdays (validação movida para o handler)
    // EXCEÇÃO: Pular validação para:
    //  - 'manual_route_addition': adições manuais à rota
    //  - 'rota_do_dia': visualização de cards na rota do dia (cliente já foi alocado)
    const skipWeekdayValidation = processedSalesCard.source === 'manual_route_addition' || 
                                  processedSalesCard.source === 'rota_do_dia';
    
    if (processedSalesCard.customerId && processedSalesCard.scheduledDate && !skipWeekdayValidation) {
      const customer = await this.getCustomer(processedSalesCard.customerId);
      
      if (customer && customer.weekdays) {
        let customerWeekdays: string[] = [];
        try {
          customerWeekdays = typeof customer.weekdays === 'string' 
            ? JSON.parse(customer.weekdays) 
            : customer.weekdays || [];
        } catch (e) {
          console.warn(`⚠️ Cliente ${customer.id} tem weekdays inválido, pulando validação`);
          customerWeekdays = []; // Garantir que seja array vazio
        }
        
        if (customerWeekdays.length > 0) {
          const scheduledDate = new Date(processedSalesCard.scheduledDate);
          const scheduledDayOfWeek = scheduledDate.getDay();
          const weekdayNames = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sab'];
          const scheduledDayName = weekdayNames[scheduledDayOfWeek];
          
          // Log de informação (validação feita no handler)
          console.log(`ℹ️ Card agendado para ${scheduledDayName}, cliente atende em: ${customerWeekdays.join(', ')}`);
        }
      }
    } else if (skipWeekdayValidation) {
      console.log(`ℹ️ [manual_route_addition] Pulando validação de weekdays - visita manual`);
    }
    
    // Sempre definir attendanceStartDate como data atual de criação
    if (!processedSalesCard.attendanceStartDate) {
      processedSalesCard.attendanceStartDate = dataCalendario(hojeBR());
    }
    
    const [newSalesCard] = await db.insert(salesCards).values(processedSalesCard as any).returning();
    return newSalesCard;
  }

  async updateSalesCard(id: string, salesCard: Partial<InsertSalesCard>): Promise<SalesCard> {
    // 🧹 Ao editar o pedido, a linha "removida" costuma chegar zerada em vez de
    // sumir do array — e era assim que o item fantasma nascia. Descarta aqui.
    const _sc: any = { ...(salesCard as any) };
    if (Array.isArray(_sc.products)) {
      _sc.products = sanitizeOrderLines(_sc.products, `updateSalesCard ${id}`).lines;
    }
    const [updatedSalesCard] = await db
      .update(salesCards)
      .set({ ..._sc as any, updatedAt: agora() })
      .where(eq(salesCards.id, id))
      .returning();
    return updatedSalesCard;
  }

  // Atualizar configurações de todos os cards futuros do mesmo cliente
  async updateAllCustomerCardsConfig(currentCardId: string, configUpdates: Partial<InsertSalesCard>): Promise<number> {
    try {
      // 1. Buscar o card atual para pegar o customerId
      const currentCard = await this.getSalesCard(currentCardId);
      if (!currentCard) {
        console.log('Card não encontrado:', currentCardId);
        return 0;
      }

      // 2. Extrair apenas os campos de configuração que devem ser replicados
      const replicableFields: Partial<InsertSalesCard> = {};
      
      const configFieldsToReplicate = [
        'routeDay',
        'recurrenceType', 
        'paymentMethod',
        'deliveryWeekdays',
        'deliveryTimeSlots',
        'deliverySaturdayTimeSlots',
        'boletoDays',
        'exclusiveVehicle',
        'vehicleTypes',
        'customerLatitude',
        'customerLongitude'
      ];

      for (const field of configFieldsToReplicate) {
        if (configUpdates[field as keyof InsertSalesCard] !== undefined) {
          (replicableFields as any)[field] = configUpdates[field as keyof InsertSalesCard];
        }
      }

      // 3. Se não há campos de configuração para replicar, retornar 0
      if (Object.keys(replicableFields).length === 0) {
        console.log('Nenhum campo de configuração para replicar');
        return 0;
      }

      console.log('📋 [PROPAGAÇÃO ADMIN] Replicando configurações para TODOS os cards do cliente:', currentCard.customerId);
      console.log('   Campos a replicar:', Object.keys(replicableFields));

      // 4. Atualizar TODOS os cards do mesmo cliente (futuros E passados)
      // EXCETO: cards finalizados (completed, no_sale, failed) e o próprio card atual
      const result = await db
        .update(salesCards)
        .set({ 
          ...replicableFields as any, 
          updatedAt: agora() 
        })
        .where(
          and(
            eq(salesCards.customerId, currentCard.customerId),
            inArray(salesCards.status, ['scheduled', 'pending', 'in_progress']), // Cards não finalizados
            ne(salesCards.id, currentCardId) // Excluir o próprio card
          )
        )
        .returning({ id: salesCards.id });

      const updatedCount = result.length;
      console.log(`✅ [PROPAGAÇÃO ADMIN] ${updatedCount} card(s) atualizado(s) com as novas configurações`);
      
      if (updatedCount > 0) {
        // Log detalhado dos cards atualizados
        const updatedIds = result.map(r => r.id).slice(0, 5); // Primeiros 5
        console.log(`   IDs atualizados (amostra): ${updatedIds.join(', ')}${result.length > 5 ? '...' : ''}`);
      }

      // 5. Se routeDay foi alterado, recalcular scheduledDate para todos os cards afetados
      if (replicableFields.routeDay !== undefined) {
        console.log('📅 [REALOCAÇÃO] Detectada mudança de routeDay, recalculando datas dos cards...');
        
        // Buscar todos os cards afetados para recalcular suas datas
        // INCLUINDO o card atual para garantir que ele também seja realocado
        const affectedCards = await db
          .select()
          .from(salesCards)
          .where(
            and(
              eq(salesCards.customerId, currentCard.customerId),
              inArray(salesCards.status, ['scheduled', 'pending', 'in_progress'])
              // REMOVIDO: ne(salesCards.id, currentCardId) - card atual DEVE ser incluído
            )
          );

        let reallocatedCount = 0;
        
        for (const card of affectedCards) {
          try {
            // Extrair horário original do card
            const originalDate = new Date(card.scheduledDate);
            const originalHours = originalDate.getHours();
            const originalMinutes = originalDate.getMinutes();

            // Normalizar datas para início do dia (00:00:00) para comparação
            const originalDateStart = new Date(originalDate);
            originalDateStart.setHours(0, 0, 0, 0);
            
            const todayStart = dataCalendario(hojeBR());
            todayStart.setHours(0, 0, 0, 0);

            // Para cards atrasados, usar data atual como referência mínima
            // Para cards futuros, manter a data original
            const referenceDate = originalDateStart < todayStart ? todayStart : originalDateStart;

            // Calcular próxima data para o novo routeDay
            const { nextDate } = calculateNextVisitDate({
              weekdays: [replicableFields.routeDay as string],
              periodicity: (card.recurrenceType || 'semanal') as 'semanal' | 'quinzenal' | 'mensal' | 'bimestral',
              referenceDate: referenceDate, // Usar max(originalDate, now) como referência
            });

            // Preservar horário original
            nextDate.setHours(originalHours, originalMinutes, 0, 0);

            // Verificação final: garantir que a nova data está no futuro
            // Se ainda está no passado (ex: hoje mas horário já passou), avançar para próximo dia válido
            const nowFinal = agora();
            if (nextDate <= nowFinal) {
              console.log(`   ⚠️ Card ${card.id}: Data calculada (${nextDate.toISOString()}) está no passado, avançando para próximo ciclo...`);
              
              // Avançar um dia e calcular novamente
              const tomorrowStart = new Date(todayStart);
              tomorrowStart.setDate(todayStart.getDate() + 1);
              
              const { nextDate: futureDate } = calculateNextVisitDate({
                weekdays: [replicableFields.routeDay as string],
                periodicity: (card.recurrenceType || 'semanal') as 'semanal' | 'quinzenal' | 'mensal' | 'bimestral',
                referenceDate: tomorrowStart, // Partir de amanhã
              });
              
              futureDate.setHours(originalHours, originalMinutes, 0, 0);
              nextDate.setTime(futureDate.getTime()); // Copiar nova data
            }

            // Atualizar scheduledDate do card
            await db
              .update(salesCards)
              .set({ 
                scheduledDate: nextDate,
                updatedAt: agora()
              })
              .where(eq(salesCards.id, card.id));

            reallocatedCount++;
            
            console.log(`   ✅ Card ${card.id} realocado: ${originalDate.toISOString().split('T')[0]} → ${nextDate.toISOString().split('T')[0]}`);
          } catch (error) {
            console.error(`   ❌ Erro ao realocar card ${card.id}:`, error);
          }
        }

        console.log(`✅ [REALOCAÇÃO] ${reallocatedCount} card(s) tiveram suas datas recalculadas`);
      }

      return updatedCount;
    } catch (error) {
      console.error('❌ Erro ao replicar configurações para todos os cards:', error);
      return 0;
    }
  }

  async updateFutureCardsConfig(currentCardId: string, configUpdates: Partial<InsertSalesCard>): Promise<number> {
    try {
      // 1. Buscar o card atual para pegar o customerId
      const currentCard = await this.getSalesCard(currentCardId);
      if (!currentCard) {
        console.log('Card não encontrado:', currentCardId);
        return 0;
      }

      // 2. Extrair apenas os campos de configuração que devem ser replicados
      const replicableFields: Partial<InsertSalesCard> = {};
      
      const configFieldsToReplicate = [
        'routeDay',
        'recurrenceType', 
        'paymentMethod',
        'deliveryWeekdays',
        'deliveryTimeSlots',
        'deliverySaturdayTimeSlots',
        'boletoDays',
        'exclusiveVehicle',
        'vehicleTypes',
        'customerLatitude',
        'customerLongitude'
      ];

      for (const field of configFieldsToReplicate) {
        if (configUpdates[field as keyof InsertSalesCard] !== undefined) {
          (replicableFields as any)[field] = configUpdates[field as keyof InsertSalesCard];
        }
      }

      // 3. Se não há campos de configuração para replicar, retornar 0
      if (Object.keys(replicableFields).length === 0) {
        console.log('Nenhum campo de configuração para replicar');
        return 0;
      }

      console.log('📋 Replicando configurações para cards futuros do cliente:', currentCard.customerId);
      console.log('Campos a replicar:', Object.keys(replicableFields));

      // 4. Atualizar todos os cards futuros (pending) do mesmo cliente
      const result = await db
        .update(salesCards)
        .set({ 
          ...replicableFields as any, 
          updatedAt: agora() 
        })
        .where(
          and(
            eq(salesCards.customerId, currentCard.customerId),
            eq(salesCards.status, 'pending'),
            gt(salesCards.scheduledDate, currentCard.scheduledDate), // apenas cards com data futura
            ne(salesCards.id, currentCardId) // excluir o próprio card
          )
        )
        .returning({ id: salesCards.id });

      const updatedCount = result.length;
      console.log(`✅ ${updatedCount} cards futuros atualizados com as novas configurações`);
      
      // 5. Se routeDay foi alterado, recalcular scheduledDate para todos os cards afetados
      if (replicableFields.routeDay !== undefined) {
        console.log('📅 [REALOCAÇÃO] Detectada mudança de routeDay, recalculando datas dos cards futuros...');
        
        // Buscar todos os cards afetados para recalcular suas datas
        // INCLUINDO o card atual (vendedores só realocam card atual + futuros)
        const affectedCards = await db
          .select()
          .from(salesCards)
          .where(
            and(
              eq(salesCards.customerId, currentCard.customerId),
              eq(salesCards.status, 'pending'),
              or(
                eq(salesCards.id, currentCardId), // Incluir card atual
                gt(salesCards.scheduledDate, currentCard.scheduledDate) // Ou cards futuros
              )
            )
          );

        let reallocatedCount = 0;
        
        for (const card of affectedCards) {
          try {
            // Extrair horário original do card
            const originalDate = new Date(card.scheduledDate);
            const originalHours = originalDate.getHours();
            const originalMinutes = originalDate.getMinutes();

            // Normalizar datas para início do dia (00:00:00) para comparação
            const originalDateStart = new Date(originalDate);
            originalDateStart.setHours(0, 0, 0, 0);
            
            const todayStart = dataCalendario(hojeBR());
            todayStart.setHours(0, 0, 0, 0);

            // Para cards atrasados, usar data atual como referência mínima
            // Para cards futuros, manter a data original
            const referenceDate = originalDateStart < todayStart ? todayStart : originalDateStart;

            // Calcular próxima data para o novo routeDay
            const { nextDate } = calculateNextVisitDate({
              weekdays: [replicableFields.routeDay as string],
              periodicity: (card.recurrenceType || 'semanal') as 'semanal' | 'quinzenal' | 'mensal' | 'bimestral',
              referenceDate: referenceDate, // Usar max(originalDate, now) como referência
            });

            // Preservar horário original
            nextDate.setHours(originalHours, originalMinutes, 0, 0);

            // Verificação final: garantir que a nova data está no futuro
            // Se ainda está no passado (ex: hoje mas horário já passou), avançar para próximo dia válido
            const nowFinal = agora();
            if (nextDate <= nowFinal) {
              console.log(`   ⚠️ Card ${card.id}: Data calculada (${nextDate.toISOString()}) está no passado, avançando para próximo ciclo...`);
              
              // Avançar um dia e calcular novamente
              const tomorrowStart = new Date(todayStart);
              tomorrowStart.setDate(todayStart.getDate() + 1);
              
              const { nextDate: futureDate } = calculateNextVisitDate({
                weekdays: [replicableFields.routeDay as string],
                periodicity: (card.recurrenceType || 'semanal') as 'semanal' | 'quinzenal' | 'mensal' | 'bimestral',
                referenceDate: tomorrowStart, // Partir de amanhã
              });
              
              futureDate.setHours(originalHours, originalMinutes, 0, 0);
              nextDate.setTime(futureDate.getTime()); // Copiar nova data
            }

            // Atualizar scheduledDate do card
            await db
              .update(salesCards)
              .set({ 
                scheduledDate: nextDate,
                updatedAt: agora()
              })
              .where(eq(salesCards.id, card.id));

            reallocatedCount++;
            
            console.log(`   ✅ Card ${card.id} realocado: ${originalDate.toISOString().split('T')[0]} → ${nextDate.toISOString().split('T')[0]}`);
          } catch (error) {
            console.error(`   ❌ Erro ao realocar card ${card.id}:`, error);
          }
        }

        console.log(`✅ [REALOCAÇÃO] ${reallocatedCount} card(s) futuro(s) tiveram suas datas recalculadas`);
      }
      
      return updatedCount;
    } catch (error) {
      console.error('Erro ao atualizar cards futuros:', error);
      return 0;
    }
  }

  // Função helper transacional: fecha card atual e cria próximo automaticamente
  async closeCardAndScheduleNext(
    cardId: string, 
    status: 'completed' | 'no_sale' | 'failed',
    updateData: Partial<InsertSalesCard>
  ): Promise<{ closedCard: SalesCard; nextCard: SalesCard | null }> {
    try {
      // 1. Atualizar o card atual com novo status e completedDate
      const completedData = {
        ...updateData,
        status,
        completedDate: agora(),
        updatedAt: agora()
      };

      const [closedCard] = await db
        .update(salesCards)
        .set(completedData as any)
        .where(eq(salesCards.id, cardId))
        .returning();

      if (!closedCard) {
        throw new Error('Card não encontrado');
      }

      // 2. Gerar próximo card automaticamente
      const nextCard = await this.generateNextSalesCard(cardId);

      console.log(`Card ${cardId} fechado com status ${status}, próximo card: ${nextCard?.id || 'nenhum'}`);

      return { closedCard, nextCard };
    } catch (error) {
      console.error('Erro ao fechar card e agendar próximo:', error);
      throw error;
    }
  }

  // Função para calcular próxima data baseada no dia da semana e periodicidade
  private calculateNextRecurrenceDate(routeDay: string, recurrenceType: string, fromDate: Date = dataCalendario(hojeBR())): Date {
    const daysOfWeek: { [key: string]: number } = {
      'domingo': 0,
      'segunda': 1,
      'terca': 2,
      'quarta': 3,
      'quinta': 4,
      'sexta': 5,
      'sabado': 6
    };

    const targetDay = daysOfWeek[routeDay.toLowerCase()];
    if (targetDay === undefined) {
      throw new Error(`Dia da semana inválido: ${routeDay}`);
    }

    const nextDate = new Date(fromDate);
    
    // Encontrar a próxima ocorrência do dia da semana
    const currentDay = nextDate.getDay();
    let daysToAdd = (targetDay - currentDay + 7) % 7;
    
    // Se é o mesmo dia, vai para a próxima semana
    if (daysToAdd === 0) {
      daysToAdd = 7;
    }

    nextDate.setDate(nextDate.getDate() + daysToAdd);

    // Aplicar periodicidade
    switch (recurrenceType) {
      case 'semanal':
        // Já calculado acima
        break;
      case 'quinzenal':
        nextDate.setDate(nextDate.getDate() + 7); // +1 semana
        break;
      case 'trisemanal':
        nextDate.setDate(nextDate.getDate() + 14); // +2 semanas
        break;
      case 'mensal':
        nextDate.setMonth(nextDate.getMonth() + 1);
        break;
      default:
        throw new Error(`Tipo de recorrência inválido: ${recurrenceType}`);
    }

    // 🗓️ DIAS ÚTEIS (seg–sex): nunca agendar sábado/domingo. Se a data cair no fim
    // de semana, avança para a próxima segunda-feira, preservando a periodicidade.
    while (nextDate.getDay() === 0 || nextDate.getDay() === 6) {
      nextDate.setDate(nextDate.getDate() + 1);
    }

    return nextDate;
  }

  // Gerar próximo card de vendas automaticamente
  async generateNextSalesCard(parentCardId: string): Promise<SalesCard | null> {
    try {
      // Buscar card pai
      const [parentCard] = await db
        .select()
        .from(salesCards)
        .where(eq(salesCards.id, parentCardId));

      if (!parentCard) {
        console.error(`❌ generateNextSalesCard: Card pai ${parentCardId} não encontrado`);
        throw new Error('Card pai não encontrado');
      }

      // Verificar se já tem próximo card gerado
      if (parentCard.nextCardId) {
        const [existingNextCard] = await db
          .select()
          .from(salesCards)
          .where(eq(salesCards.id, parentCard.nextCardId));
        
        if (existingNextCard) {
          console.log(`♻️ generateNextSalesCard: Retornando card existente ${existingNextCard.id} para cliente ${parentCard.customerId}`);
          return existingNextCard;
        }
      }

      // Buscar dados do cliente para usar weekdays e visitPeriodicity
      const [customer] = await db
        .select()
        .from(customers)
        .where(eq(customers.id, parentCard.customerId));

      if (!customer) {
        throw new Error('Cliente não encontrado');
      }

      // Usar o novo módulo de agendamento se cliente tiver weekdays e visitPeriodicity
      let nextDate: Date;
      
      if (customer.weekdays && customer.visitPeriodicity) {
        const { calculateNextVisitDate } = await import('@shared/visitSchedule');
        
        let parsedWeekdays: string[] = [];
        try {
          parsedWeekdays = typeof customer.weekdays === 'string' 
            ? JSON.parse(customer.weekdays) 
            : customer.weekdays;
        } catch (e) {
          console.error('Erro ao parsear weekdays:', e);
          parsedWeekdays = [];
        }

        if (parsedWeekdays.length > 0) {
          const result = calculateNextVisitDate({
            weekdays: parsedWeekdays as any[],
            periodicity: customer.visitPeriodicity as any,
            lastCompletedDate: parentCard.completedDate || parentCard.scheduledDate,
            serviceStartDate: customer.serviceStartDate ? new Date(customer.serviceStartDate) : undefined
          });
          nextDate = result.nextDate;
        } else {
          // Fallback para lógica antiga se weekdays não estiver configurado
          nextDate = this.calculateNextRecurrenceDate(
            parentCard.routeDay,
            parentCard.recurrenceType,
            parentCard.scheduledDate
          );
        }
      } else {
        // Fallback para lógica antiga se cliente não tiver novos campos
        nextDate = this.calculateNextRecurrenceDate(
          parentCard.routeDay,
          parentCard.recurrenceType,
          parentCard.scheduledDate
        );
      }

      // Derivar routeDay do scheduledDate
      const dayOfWeek = nextDate.getDay();
      const weekdayNames = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sab'];
      const derivedRouteDay = weekdayNames[dayOfWeek];
      
      // Verificar se já existe um card para este cliente nesta data (prevenir duplicatas)
      const [existingCard] = await db
        .select()
        .from(salesCards)
        .where(
          and(
            eq(salesCards.customerId, parentCard.customerId),
            sql`DATE(${salesCards.scheduledDate}) = DATE(${nextDate.toISOString()})`
          )
        )
        .limit(1);
      
      if (existingCard) {
        console.log(`♻️ generateNextSalesCard: Card já existe para ${parentCard.customerId} na data ${nextDate.toISOString().split('T')[0]}, retornando card existente ${existingCard.id}`);
        
        // Atualizar card pai com referência ao card existente se ainda não tiver
        if (!parentCard.nextCardId) {
          await db
            .update(salesCards)
            .set({ nextCardId: existingCard.id })
            .where(eq(salesCards.id, parentCardId));
          console.log(`🔗 Card pai ${parentCardId} atualizado com next_card_id existente: ${existingCard.id}`);
        }
        
        return existingCard;
      }
      
      // Criar novo card copiando dados da venda anterior
      // IMPORTANTE: Usar seller_id do CLIENTE, não do card pai (para corrigir vendedores incorretos)
      const nextCardData: InsertSalesCard = {
        customerId: parentCard.customerId,
        sellerId: customer.sellerId || parentCard.sellerId, // Priorizar seller_id do cliente
        status: 'pending',
        scheduledDate: nextDate,
        attendanceStartDate: dataCalendario(hojeBR()), // Data de início de atendimento = data de criação
        routeDay: derivedRouteDay, // Usar dia derivado do scheduledDate
        recurrenceType: customer.visitPeriodicity || parentCard.recurrenceType,
        isRecurring: parentCard.isRecurring,
        parentCardId: parentCardId,
        // NAO copiar produtos/valor da venda anterior: o card recorrente nasce em branco.
        // O vendedor pode preencher com o pedido anterior usando o botao "Preencher card com
        // dados do pedido anterior" na tela de venda, que consulta /last-order sob demanda.
        products: [] as any,
        saleValue: null as any,
        paymentMethod: parentCard.paymentMethod,
        operationType: parentCard.operationType,
        boletoDays: parentCard.boletoDays,
        deliveryTimeSlots: parentCard.deliveryTimeSlots,
        deliverySaturdayTimeSlots: parentCard.deliverySaturdayTimeSlots,
        customerLatitude: parentCard.customerLatitude,
        customerLongitude: parentCard.customerLongitude,
        exclusiveVehicle: parentCard.exclusiveVehicle || false,
        vehicleTypes: (parentCard.vehicleTypes || []) as any
      };

      console.log(`📝 Tentando criar card para cliente ${parentCard.customerId}, data: ${nextDate.toISOString().split('T')[0]}`);
      
      // Usar onConflictDoNothing para evitar erros em caso de duplicatas
      const newCards = await db.insert(salesCards)
        .values(nextCardData as any)
        .onConflictDoNothing()
        .returning();

      // Se nenhum card foi retornado, significa que já existia (conflito)
      if (!newCards || newCards.length === 0) {
        console.log(`⚠️ Card já existe para cliente ${parentCard.customerId} na data ${nextDate.toISOString().split('T')[0]}, buscando card existente`);
        
        // Buscar o card existente
        const [found] = await db.select()
          .from(salesCards)
          .where(
            and(
              eq(salesCards.customerId, parentCard.customerId),
              sql`DATE(${salesCards.scheduledDate}) = DATE(${nextDate.toISOString()})`
            )
          )
          .limit(1);
        
        if (found) {
          // Atualizar card pai com referência ao card existente
          if (!parentCard.nextCardId) {
            await db.update(salesCards)
              .set({ nextCardId: found.id })
              .where(eq(salesCards.id, parentCardId));
          }
          return found;
        }
        
        console.error(`❌ Card não foi criado e não foi encontrado para cliente ${parentCard.customerId}`);
        return null;
      }

      const newCard = newCards[0];
      console.log(`✅ Card criado: ${newCard.id} para cliente ${parentCard.customerId}, data: ${newCard.scheduledDate}`);

      // Atualizar card pai com referência ao próximo
      await db
        .update(salesCards)
        .set({ nextCardId: newCard.id })
        .where(eq(salesCards.id, parentCardId));

      console.log(`🔗 Card pai ${parentCardId} atualizado com next_card_id: ${newCard.id}`);

      return newCard;
    } catch (error) {
      console.error(`❌ ERRO ao gerar próximo card para ${parentCardId}:`, error);
      return null;
    }
  }

  // Buscar cards por dia da semana e data
  async getSalesCardsByDayAndDate(
    sellerId: string, 
    routeDay: string, 
    startDate: Date, 
    endDate: Date,
    limit: number = 20,
    offset: number = 0
  ): Promise<SalesCardWithRelations[]> {
    const cardsWithRelations = await db
      .select({
        // Sales card fields
        id: salesCards.id,
        customerId: salesCards.customerId,
        sellerId: salesCards.sellerId,
        status: salesCards.status,
        scheduledDate: salesCards.scheduledDate,
        completedDate: salesCards.completedDate,
        saleValue: salesCards.saleValue,
        noSaleReason: salesCards.noSaleReason,
        notes: salesCards.notes,
        products: salesCards.products,
        routeDay: salesCards.routeDay,
        recurrenceType: salesCards.recurrenceType,
        isRecurring: salesCards.isRecurring,
        parentCardId: salesCards.parentCardId,
        nextCardId: salesCards.nextCardId,
        duplicatedFromId: salesCards.duplicatedFromId,
        telemarketingAssignedTo: salesCards.telemarketingAssignedTo,
        telemarketingDate: salesCards.telemarketingDate,
        telemarketingNotes: salesCards.telemarketingNotes,
        deliveryStatus: salesCards.deliveryStatus,
        deliveryScheduledDate: salesCards.deliveryScheduledDate,
        deliveryCompletedDate: salesCards.deliveryCompletedDate,
        deliveryFailureReason: salesCards.deliveryFailureReason,
        deliveryNotes: salesCards.deliveryNotes,
        deliveryDriverId: salesCards.deliveryDriverId,
        trackingCode: salesCards.trackingCode,
        omieOrderId: salesCards.omieOrderId,
        invoiceNumber: salesCards.invoiceNumber,
        paymentMethod: salesCards.paymentMethod,
        operationType: salesCards.operationType,
        createdAt: salesCards.createdAt,
        updatedAt: salesCards.updatedAt,
        // Customer fields
        customer: {
          id: customers.id,
          name: customers.name,
          customerType: customers.customerType,
          cpf: customers.cpf,
          cnpj: customers.cnpj,
          companyName: customers.companyName,
          fantasyName: customers.fantasyName,
          phone: customers.phone,
          email: customers.email,
          address: customers.address,
          city: customers.city,
          state: customers.state,
          zipCode: customers.zipCode,
          route: customers.route,
          sellerId: customers.sellerId,
          weekdays: customers.weekdays,
          visitPeriodicity: customers.visitPeriodicity,
          latitude: customers.latitude,
          longitude: customers.longitude,
          virtualService: customers.virtualService,
          isActive: customers.isActive,
          lastSaleDate: customers.lastSaleDate,
          lastSaleValue: customers.lastSaleValue,
          createdAt: customers.createdAt,
          updatedAt: customers.updatedAt,
        },
        // Seller fields
        seller: {
          id: users.id,
          email: users.email,
          firstName: users.firstName,
          lastName: users.lastName,
          profileImageUrl: users.profileImageUrl,
          role: users.role,
          route: users.route,
          isActive: users.isActive,
          createdAt: users.createdAt,
          updatedAt: users.updatedAt,
        }
      })
      .from(salesCards)
      .innerJoin(customers, eq(salesCards.customerId, customers.id))
      .innerJoin(users, eq(salesCards.sellerId, users.id))
      .where(
        sellerId
          ? and(
              or(
                eq(salesCards.sellerId, sellerId),
                eq(customers.sellerId, sellerId)
              ),
              eq(salesCards.routeDay, routeDay),
              gte(salesCards.scheduledDate, startDate),
              lte(salesCards.scheduledDate, endDate)
            )
          : and(
              eq(salesCards.routeDay, routeDay),
              gte(salesCards.scheduledDate, startDate),
              lte(salesCards.scheduledDate, endDate)
            )
      )
      .orderBy(salesCards.scheduledDate)
      .limit(limit)
      .offset(offset);

    return cardsWithRelations as SalesCardWithRelations[];
  }

  // Buscar cards por intervalo de datas (todos os dias da semana)
  async getSalesCardsByDateRange(
    sellerId: string | undefined,
    startDate: Date,
    endDate: Date,
    limit: number = 20,
    offset: number = 0
  ): Promise<SalesCardWithRelations[]> {
    const cardsWithRelations = await db
      .select({
        // Sales card fields
        id: salesCards.id,
        customerId: salesCards.customerId,
        sellerId: salesCards.sellerId,
        status: salesCards.status,
        scheduledDate: salesCards.scheduledDate,
        completedDate: salesCards.completedDate,
        saleValue: salesCards.saleValue,
        noSaleReason: salesCards.noSaleReason,
        notes: salesCards.notes,
        products: salesCards.products,
        routeDay: salesCards.routeDay,
        recurrenceType: salesCards.recurrenceType,
        isRecurring: salesCards.isRecurring,
        parentCardId: salesCards.parentCardId,
        nextCardId: salesCards.nextCardId,
        duplicatedFromId: salesCards.duplicatedFromId,
        telemarketingAssignedTo: salesCards.telemarketingAssignedTo,
        telemarketingDate: salesCards.telemarketingDate,
        telemarketingNotes: salesCards.telemarketingNotes,
        deliveryStatus: salesCards.deliveryStatus,
        deliveryScheduledDate: salesCards.deliveryScheduledDate,
        deliveryCompletedDate: salesCards.deliveryCompletedDate,
        deliveryFailureReason: salesCards.deliveryFailureReason,
        deliveryNotes: salesCards.deliveryNotes,
        deliveryDriverId: salesCards.deliveryDriverId,
        trackingCode: salesCards.trackingCode,
        omieOrderId: salesCards.omieOrderId,
        invoiceNumber: salesCards.invoiceNumber,
        paymentMethod: salesCards.paymentMethod,
        operationType: salesCards.operationType,
        createdAt: salesCards.createdAt,
        updatedAt: salesCards.updatedAt,
        // Customer fields
        customer: {
          id: customers.id,
          name: customers.name,
          customerType: customers.customerType,
          cpf: customers.cpf,
          cnpj: customers.cnpj,
          companyName: customers.companyName,
          fantasyName: customers.fantasyName,
          phone: customers.phone,
          email: customers.email,
          address: customers.address,
          city: customers.city,
          state: customers.state,
          zipCode: customers.zipCode,
          route: customers.route,
          sellerId: customers.sellerId,
          weekdays: customers.weekdays,
          visitPeriodicity: customers.visitPeriodicity,
          latitude: customers.latitude,
          longitude: customers.longitude,
          virtualService: customers.virtualService,
          isActive: customers.isActive,
          lastSaleDate: customers.lastSaleDate,
          lastSaleValue: customers.lastSaleValue,
          createdAt: customers.createdAt,
          updatedAt: customers.updatedAt,
        },
        // Seller fields
        seller: {
          id: users.id,
          email: users.email,
          firstName: users.firstName,
          lastName: users.lastName,
          profileImageUrl: users.profileImageUrl,
          role: users.role,
          route: users.route,
          isActive: users.isActive,
          createdAt: users.createdAt,
          updatedAt: users.updatedAt,
        }
      })
      .from(salesCards)
      .innerJoin(customers, eq(salesCards.customerId, customers.id))
      .innerJoin(users, eq(salesCards.sellerId, users.id))
      .where(
        sellerId
          ? and(
              or(
                eq(salesCards.sellerId, sellerId),
                eq(customers.sellerId, sellerId)
              ),
              gte(salesCards.scheduledDate, startDate),
              lte(salesCards.scheduledDate, endDate)
            )
          : and(
              gte(salesCards.scheduledDate, startDate),
              lte(salesCards.scheduledDate, endDate)
            )
      )
      .orderBy(salesCards.scheduledDate)
      .limit(limit)
      .offset(offset);

    return cardsWithRelations as SalesCardWithRelations[];
  }

  // 🛡️ BLINDAGEM (28/jul/2026, revertida em b257db43, restaurada em 05/set/2026 — E1):
  // card com VENDA (sale_value > 0) ou com PRODUTOS é um PEDIDO REAL. Exclusão só passa com
  // { force: true } (endpoint admin deliberado de excluir pedido do hotsite). Qualquer outra
  // chamada recebe erro em vez de apagar em silêncio.
  async deleteSalesCard(id: string, opts?: { force?: boolean }): Promise<void> {
    if (!opts?.force) {
      const guarded = await db
        .delete(salesCards)
        .where(and(
          eq(salesCards.id, id),
          sql`(${salesCards.saleValue} IS NULL OR ${salesCards.saleValue}::numeric = 0)`,
          sql`(${salesCards.products} IS NULL OR jsonb_typeof(${salesCards.products}) <> 'array' OR jsonb_array_length(${salesCards.products}) = 0)`
        ))
        .returning({ id: salesCards.id });
      if (!guarded.length) {
        const [ainda] = await db.select({ id: salesCards.id }).from(salesCards).where(eq(salesCards.id, id));
        if (ainda) throw new Error('CARD_COM_VENDA: este card tem valor/produtos (é um PEDIDO) e não pode ser excluído por esta rota.');
      }
      return;
    }
    await db.delete(salesCards).where(eq(salesCards.id, id));
  }

  // ⛔ (E1, 05/set/2026) Exclusão em massa de TODOS os cards desativada: era `db.delete(salesCards)`
  // sem WHERE, acessível por botão. Mantida a assinatura para não quebrar chamadores.
  async deleteAllSalesCards(): Promise<number> {
    throw new Error('DESATIVADO: exclusão em massa de todos os cards foi removida em 05/set/2026 (risco de perda de pedidos).');
  }

  async getSalesCardsByDate(date: Date, sellerId?: string, customerId?: string): Promise<SalesCardWithRelations[]> {
    // Formatar data como YYYY-MM-DD para comparação
    const targetDate = date.toISOString().split('T')[0];

    // Converter timestamptz para date no timezone de São Paulo
    // Sintaxe correta: (col AT TIME ZONE 'America/Sao_Paulo')::date
    let whereConditions;

    if (sellerId) {
      whereConditions = and(
        or(
          eq(salesCards.sellerId, sellerId),
          eq(customers.sellerId, sellerId)
        ),
        or(
          // Permanent cards: converter nextVisitDate para date em BRT
          and(
            eq(salesCards.isPermanent, true),
            sql`(${salesCards.nextVisitDate})::date = ${targetDate}`,
            inArray(salesCards.status, ['pending', 'open'])
          ),
          // Legacy cards: converter scheduledDate para date em BRT
          and(
            or(
              eq(salesCards.isPermanent, false),
              isNull(salesCards.isPermanent)
            ),
            sql`(${salesCards.scheduledDate})::date = ${targetDate}`
          )
        )
      );
    } else {
      whereConditions = or(
        // Permanent cards: converter nextVisitDate para date em BRT
        and(
          eq(salesCards.isPermanent, true),
          sql`(${salesCards.nextVisitDate})::date = ${targetDate}`,
          inArray(salesCards.status, ['pending', 'open'])
        ),
        // Legacy cards: converter scheduledDate para date em BRT
        and(
          or(
            eq(salesCards.isPermanent, false),
            isNull(salesCards.isPermanent)
          ),
          sql`(${salesCards.scheduledDate})::date = ${targetDate}`
        )
      );
    }
    
    // PERFORMANCE: quando um customerId é informado, filtra por ele DIRETO no SQL — evita
    // carregar TODOS os cards da data (o que causava timeout/503 ao abrir 1 card em rotas grandes).
    if (customerId) {
      whereConditions = and(whereConditions, eq(salesCards.customerId, customerId));
    }

    const result = await db
      .select()
      .from(salesCards)
      .leftJoin(customers, eq(salesCards.customerId, customers.id))
      .leftJoin(users, eq(salesCards.sellerId, users.id))
      .where(whereConditions)
      .orderBy(desc(salesCards.scheduledDate));

    console.log(`📊 getSalesCardsByDate: Encontrados ${result.length} cards para ${date.toLocaleDateString('pt-BR')} ${sellerId ? `(vendedor: ${sellerId})` : ''}${customerId ? ` (cliente: ${customerId})` : ''}`);
    
    // Filtrar cards com customer inválido para evitar erros
    return result
      .filter(row => row.customers !== null && row.sales_cards !== null && row.sales_cards !== undefined)
      .map(row => ({
        ...(row.sales_cards || {}),
        customer: row.customers!,
        seller: row.users || null,
      }));
  }

  async getOverdueSalesCards(sellerId?: string): Promise<SalesCardWithRelations[]> {
    const now = dataCalendario(hojeBR());
    
    let whereConditions = and(
      lte(salesCards.scheduledDate, now),
      inArray(salesCards.status, ['pending', 'in_progress'])
    );
    
    if (sellerId) {
      whereConditions = and(
        lte(salesCards.scheduledDate, now),
        inArray(salesCards.status, ['pending', 'in_progress']),
        or(
          eq(salesCards.sellerId, sellerId),
          eq(customers.sellerId, sellerId)
        )
      );
    }
    
    const result = await db
      .select()
      .from(salesCards)
      .leftJoin(customers, eq(salesCards.customerId, customers.id))
      .leftJoin(users, eq(salesCards.sellerId, users.id))
      .where(whereConditions)
      .orderBy(desc(salesCards.scheduledDate));
    
    // Filtrar cards com customer inválido para evitar erros
    return result
      .filter(row => row.customers !== null && row.sales_cards !== null && row.sales_cards !== undefined)
      .map(row => ({
        ...(row.sales_cards || {}),
        customer: row.customers!,
        seller: row.users || null,
      }));
  }

  // Buscar cards criticamente atrasados (pending com mais de 3 dias de atraso)
  async getCriticallyOverdueCards(sellerId?: string): Promise<SalesCardWithRelations[]> {
    // Calcular data limite: hoje - 3 dias no timezone do Brasil (UTC-3)
    const now = dataCalendario(hojeBR());
    
    const threeDaysAgo = new Date(now);
    threeDaysAgo.setDate(threeDaysAgo.getDate() - 3);
    threeDaysAgo.setHours(23, 59, 59, 999); // Fim do dia há 3 dias
    
    let whereConditions = and(
      lte(salesCards.scheduledDate, threeDaysAgo),
      eq(salesCards.status, 'pending')
    );
    
    if (sellerId) {
      whereConditions = and(
        lte(salesCards.scheduledDate, threeDaysAgo),
        eq(salesCards.status, 'pending'),
        eq(salesCards.sellerId, sellerId)
      );
    }
    
    const result = await db
      .select()
      .from(salesCards)
      .leftJoin(customers, eq(salesCards.customerId, customers.id))
      .leftJoin(users, eq(salesCards.sellerId, users.id))
      .where(whereConditions)
      .orderBy(salesCards.scheduledDate);
    
    // Filtrar cards com customer inválido para evitar erros
    return result
      .filter(row => row.customers !== null && row.sales_cards !== null && row.sales_cards !== undefined)
      .map(row => ({
        ...(row.sales_cards || {}),
        customer: row.customers!,
        seller: row.users || null,
      }));
  }

  async duplicateSalesCard(id: string, newDate: Date): Promise<SalesCard> {
    const originalCard = await this.getSalesCard(id);
    if (!originalCard) {
      throw new Error('Sales card not found');
    }
    
    // CÓPIA INDEPENDENTE (04/2026): a duplicação passa a copiar TODOS os produtos e o valor
    // do pedido de origem, abrindo o card novo já preenchido para conferência/edição/envio.
    // NÃO gravamos mais `duplicatedFromId`: o card novo fica DESVINCULADO do original — assim
    // o pedido duplicado não soma nem mescla com o que deu origem à duplicação (bug relatado:
    // formulário vinha em branco e, ao salvar, somava com o antigo).
    const [newCard] = await db
      .insert(salesCards)
      .values({
        customerId: originalCard.customerId,
        sellerId: originalCard.sellerId,
        status: 'pending',
        scheduledDate: newDate,
        products: (originalCard.products as any) ?? [],
        saleValue: originalCard.saleValue ?? null,
        notes: originalCard.notes,
        routeDay: originalCard.routeDay,
        recurrenceType: originalCard.recurrenceType,
        paymentMethod: originalCard.paymentMethod,
        operationType: originalCard.operationType,
      } as any)
      .returning();
    
    // Criar ou vincular visit_agenda para permitir check-in/check-out
    try {
      // Buscar dados do cliente para a visita
      const customer = await this.getCustomer(originalCard.customerId);
      
      if (customer) {
        // Verificar se já existe visita para este cliente na data
        const existingVisit = await db.select()
          .from(visitAgenda)
          .where(and(
            eq(visitAgenda.customerId, originalCard.customerId),
            sql`DATE(${visitAgenda.scheduledDate}) = DATE(${newDate})`
          ))
          .limit(1);
        
        if (existingVisit.length > 0) {
          // Atualizar visita existente com novo salesCardId
          await db.update(visitAgenda)
            .set({ 
              salesCardId: newCard.id,
              visitStatus: 'pending' // Reset status
            })
            .where(eq(visitAgenda.id, existingVisit[0].id));
          console.log(`✅ [DUPLICATE] Visita existente ${existingVisit[0].id} vinculada ao card duplicado ${newCard.id}`);
        } else {
          // Criar nova visita
          await db.insert(visitAgenda)
            .values({
              customerId: originalCard.customerId,
              sellerId: originalCard.sellerId,
              scheduledDate: newDate,
              routeDay: originalCard.routeDay || 'Seg',
              recurrenceType: originalCard.recurrenceType || 'semanal',
              visitStatus: 'pending',
              customerName: customer.fantasyName || customer.name || 'Cliente',
              customerLatitude: customer.latitude,
              customerLongitude: customer.longitude,
              customerAddress: customer.address,
              salesCardId: newCard.id,
              isVirtual: false
            } as any);
          console.log(`✅ [DUPLICATE] Nova visita criada para card duplicado ${newCard.id}`);
        }
      }
    } catch (visitError) {
      // Não falhar a duplicação se não conseguir criar visita
      console.error(`⚠️ [DUPLICATE] Erro ao criar visita para card duplicado:`, visitError);
    }
    
    return newCard;
  }

  /**
   * Busca o card permanente de um cliente ou cria um novo se não existir
   * Card permanente: único card por cliente usado para registrar todos os pedidos
   */
  async getOrCreatePermanentCard(customerId: string, sellerId: string): Promise<SalesCard> {
    // Tentar buscar card permanente existente
    const existingCard = await this.getPermanentCardByCustomer(customerId);
    
    if (existingCard) {
      return existingCard;
    }
    
    // Buscar informações do cliente para configurar o card
    const customer = await this.getCustomer(customerId);
    if (!customer) {
      throw new Error('Cliente não encontrado');
    }
    
    // Pegar primeiro dia de visita do cliente
    let weekdays: string[] = [];
    try {
      weekdays = JSON.parse(customer.weekdays || '[]');
    } catch (e) {
      weekdays = ['Dom']; // Fallback
    }
    
    const firstWeekday = weekdays[0] || 'Dom';
    
    // Criar card permanente
    const [permanentCard] = await db
      .insert(salesCards)
      .values({
        customerId,
        sellerId,
        status: 'pending',
        scheduledDate: dataCalendario(hojeBR()), // Data de criação
        routeDay: firstWeekday,
        recurrenceType: customer.visitPeriodicity || 'semanal',
        paymentMethod: 'a_vista',
        operationType: 'venda',
        isRecurring: false, // Card permanente não gera novos cards
        notes: 'Card permanente - histórico de pedidos',
      } as any)
      .returning();
    
    return permanentCard;
  }

  /**
   * Busca o card permanente de um cliente
   * Critério: card mais antigo ativo do cliente (será consolidado na migração)
   */
  async getPermanentCardByCustomer(customerId: string): Promise<SalesCard | undefined> {
    const [card] = await db
      .select()
      .from(salesCards)
      .where(eq(salesCards.customerId, customerId))
      .orderBy(salesCards.createdAt) // Card mais antigo
      .limit(1);
    
    return card;
  }

  // ==================== ORDER HISTORY OPERATIONS ====================

  async createOrderHistory(order: InsertOrderHistory): Promise<OrderHistory> {
    const [newOrder] = await db
      .insert(orderHistory)
      .values(order as any)
      .returning();
    
    return newOrder;
  }

  async getOrderHistoryByCard(salesCardId: string): Promise<OrderHistory[]> {
    const orders = await db
      .select()
      .from(orderHistory)
      .where(eq(orderHistory.salesCardId, salesCardId))
      .orderBy(desc(orderHistory.orderDate));
    
    return orders;
  }

  async getOrderHistoryById(id: string): Promise<OrderHistory | undefined> {
    const [order] = await db
      .select()
      .from(orderHistory)
      .where(eq(orderHistory.id, id));
    
    return order;
  }

  async updateOrderHistory(id: string, orderData: Partial<InsertOrderHistory>): Promise<OrderHistory> {
    const [updatedOrder] = await db
      .update(orderHistory)
      .set({ ...orderData, updatedAt: agora() })
      .where(eq(orderHistory.id, id))
      .returning();
    
    if (!updatedOrder) {
      throw new Error('Pedido não encontrado');
    }
    
    return updatedOrder;
  }

  async deleteOrderHistory(id: string): Promise<void> {
    await db.delete(orderHistory).where(eq(orderHistory.id, id));
  }

  // Função helper para calcular distância entre dois pontos (Haversine formula)
  private calculateDistance(
    lat1: number, 
    lon1: number, 
    lat2: number, 
    lon2: number
  ): number {
    const R = 6371; // Raio da Terra em km
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = 
      Math.sin(dLat/2) * Math.sin(dLat/2) +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
      Math.sin(dLon/2) * Math.sin(dLon/2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
    return R * c; // Distância em km
  }

  // Otimizar rota usando algoritmo Nearest Neighbor (TSP simplificado)
  async getOptimizedRoute(
    sellerId: string,
    date: Date
  ): Promise<{ cards: SalesCardWithRelations[]; totalDistance: number; seller: any }> {
    // 1. Buscar vendedor com coordenadas de casa
    const [seller] = await db
      .select()
      .from(users)
      .where(eq(users.id, sellerId));

    if (!seller || !seller.homeLatitude || !seller.homeLongitude) {
      throw new Error('Vendedor não encontrado ou sem coordenadas de casa cadastradas');
    }

    const homeCoords = {
      lat: parseFloat(seller.homeLatitude),
      lng: parseFloat(seller.homeLongitude)
    };

    // 2. Buscar cards da data especificada
    const cards = await this.getSalesCardsByDate(date, sellerId);

    // 3. Filtrar apenas cards com coordenadas válidas
    const cardsWithCoords = cards.filter(card => 
      card.customer.latitude && 
      card.customer.longitude
    );

    if (cardsWithCoords.length === 0) {
      return { cards: [], totalDistance: 0, seller };
    }

    // 4. Aplicar algoritmo Nearest Neighbor
    const optimizedCards: SalesCardWithRelations[] = [];
    const remaining = [...cardsWithCoords];
    let currentPosition = homeCoords;
    let totalDistance = 0;

    while (remaining.length > 0) {
      // Encontrar o card mais próximo da posição atual
      let nearestIndex = 0;
      let nearestDistance = Infinity;

      remaining.forEach((card, index) => {
        const distance = this.calculateDistance(
          currentPosition.lat,
          currentPosition.lng,
          parseFloat(card.customer.latitude!),
          parseFloat(card.customer.longitude!)
        );

        if (distance < nearestDistance) {
          nearestDistance = distance;
          nearestIndex = index;
        }
      });

      // Adicionar o card mais próximo à rota
      const nearestCard = remaining[nearestIndex];
      optimizedCards.push(nearestCard);
      totalDistance += nearestDistance;

      // Atualizar posição atual
      currentPosition = {
        lat: parseFloat(nearestCard.customer.latitude!),
        lng: parseFloat(nearestCard.customer.longitude!)
      };

      // Remover card da lista de pendentes
      remaining.splice(nearestIndex, 1);
    }

    // 5. Adicionar distância de volta para casa
    if (optimizedCards.length > 0) {
      const lastCard = optimizedCards[optimizedCards.length - 1];
      const returnDistance = this.calculateDistance(
        parseFloat(lastCard.customer.latitude!),
        parseFloat(lastCard.customer.longitude!),
        homeCoords.lat,
        homeCoords.lng
      );
      totalDistance += returnDistance;
    }

    return {
      cards: optimizedCards,
      totalDistance: Math.round(totalDistance * 10) / 10, // Arredondar para 1 casa decimal
      seller
    };
  }

  // Message template operations
  async getMessageTemplates(): Promise<MessageTemplate[]> {
    return await db.select().from(messageTemplates).where(eq(messageTemplates.isActive, true));
  }

  async getMessageTemplate(id: string): Promise<MessageTemplate | undefined> {
    const [template] = await db.select().from(messageTemplates).where(eq(messageTemplates.id, id));
    return template;
  }

  async createMessageTemplate(template: InsertMessageTemplate): Promise<MessageTemplate> {
    const [newTemplate] = await db.insert(messageTemplates).values(template).returning();
    return newTemplate;
  }

  async updateMessageTemplate(id: string, template: Partial<InsertMessageTemplate>): Promise<MessageTemplate> {
    const [updatedTemplate] = await db
      .update(messageTemplates)
      .set({ ...template, updatedAt: agora() })
      .where(eq(messageTemplates.id, id))
      .returning();
    return updatedTemplate;
  }

  async deleteMessageTemplate(id: string): Promise<void> {
    await db.update(messageTemplates).set({ isActive: false }).where(eq(messageTemplates.id, id));
  }

  // Message history operations
  async getMessageHistory(customerId?: string): Promise<MessageHistory[]> {
    if (customerId) {
      return await db.select().from(messageHistory)
        .where(eq(messageHistory.customerId, customerId))
        .orderBy(desc(messageHistory.sentAt));
    }
    
    return await db.select().from(messageHistory).orderBy(desc(messageHistory.sentAt));
  }

  async createMessageHistory(history: InsertMessageHistory): Promise<MessageHistory> {
    const [newHistory] = await db.insert(messageHistory).values(history).returning();
    return newHistory;
  }

  // Dashboard stats
  async getDashboardStats(sellerId?: string): Promise<{
    todaySales: number;
    todayClients: number;
    overdueClients: number;
    conversionRate: number;
  }> {
    // Inicio do dia de HOJE no Brasil, como INSTANTE (03:00Z). NAO aplicar setHours:
    // instanteBR() ja devolve o instante certo e setHours(0,0,0,0) o jogaria para 00:00Z,
    // ou seja, 21:00 BRT de ontem. Ver shared/tempo.ts.
    const today = instanteBR(hojeBR());
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    
    // Today's sales
    let todaySalesQuery = db
      .select({ value: sql<number>`COALESCE(SUM(${salesCards.saleValue}), 0)` })
      .from(salesCards)
      .where(
        and(
          gte(salesCards.completedDate, today),
          lte(salesCards.completedDate, tomorrow),
          eq(salesCards.status, 'completed')
        )
      );
    
    if (sellerId) {
      todaySalesQuery = db
        .select({ value: sql<number>`COALESCE(SUM(${salesCards.saleValue}), 0)` })
        .from(salesCards)
        .where(
          and(
            gte(salesCards.completedDate, today),
            lte(salesCards.completedDate, tomorrow),
            eq(salesCards.status, 'completed'),
            eq(salesCards.sellerId, sellerId)
          )
        );
    }
    
    const [todaySalesResult] = await todaySalesQuery;
    
    // Today's clients
    let todayClientsQuery = db
      .select({ count: sql<number>`COUNT(*)` })
      .from(salesCards)
      .where(
        and(
          gte(salesCards.scheduledDate, today),
          lte(salesCards.scheduledDate, tomorrow)
        )
      );
    
    if (sellerId) {
      todayClientsQuery = db
        .select({ count: sql<number>`COUNT(*)` })
        .from(salesCards)
        .where(
          and(
            gte(salesCards.scheduledDate, today),
            lte(salesCards.scheduledDate, tomorrow),
            eq(salesCards.sellerId, sellerId)
          )
        );
    }
    
    const [todayClientsResult] = await todayClientsQuery;
    
    // Overdue clients
    const overdueCards = await this.getOverdueSalesCards(sellerId);
    
    // Conversion rate (today: completed sales / total clients today)
    let todayCompletedQuery = db
      .select({ count: sql<number>`COUNT(*)` })
      .from(salesCards)
      .where(
        and(
          gte(salesCards.scheduledDate, today),
          lte(salesCards.scheduledDate, tomorrow),
          eq(salesCards.status, 'completed')
        )
      );
    
    if (sellerId) {
      todayCompletedQuery = db
        .select({ count: sql<number>`COUNT(*)` })
        .from(salesCards)
        .where(
          and(
            gte(salesCards.scheduledDate, today),
            lte(salesCards.scheduledDate, tomorrow),
            eq(salesCards.status, 'completed'),
            eq(salesCards.sellerId, sellerId)
          )
        );
    }
    
    const [todayCompletedResult] = await todayCompletedQuery;
    
    const conversionRate = todayClientsResult.count > 0 
      ? Math.round((todayCompletedResult.count / todayClientsResult.count) * 100)
      : 0;
    
    return {
      todaySales: todaySalesResult.value || 0,
      todayClients: todayClientsResult.count || 0,
      overdueClients: overdueCards.length,
      conversionRate,
    };
  }

  async getSellersStats(): Promise<Array<{
    sellerId: string;
    sellerName: string;
    activeClients: number;
    positivatedThisMonth: number;
    positivationRate: number;
  }>> {
    // Buscar todos os vendedores ativos
    const activeUsers = await db
      .select()
      .from(users)
      .where(
        and(
          eq(users.isActive, true),
          inArray(users.role, ['vendedor', 'coordinator', 'admin'])
        )
      );

    // Definir início do mês atual
    // Inicio do mes no Brasil, como INSTANTE: 03:00Z do dia 1 = meia-noite BRT.
    // setDate(1) sobre instanteBR() ja entrega isso; setHours(0,0,0,0) estragaria.
    const currentMonthStart = instanteBR(hojeBR());
    currentMonthStart.setDate(1);

    const sellersStats = [];

    for (const user of activeUsers) {
      // Contar clientes ativos usando o mesmo critério da listagem de clientes
      const [activeClientsCount] = await db
        .select({ count: sql`COUNT(*)`.mapWith(Number) })
        .from(customers)
        .where(
          and(
            eq(customers.sellerId, user.id),
            eq(customers.isActive, true)
          )
        );

      // Contar clientes positivados no mês atual
      const [positivatedCount] = await db
        .select({ count: sql`COUNT(DISTINCT ${salesCards.customerId})`.mapWith(Number) })
        .from(salesCards)
        .innerJoin(customers, eq(salesCards.customerId, customers.id))
        .where(
          and(
            eq(customers.sellerId, user.id),
            eq(salesCards.status, 'completed'),
            gte(salesCards.completedDate, currentMonthStart),
            sql`${salesCards.saleValue} > 0`
          )
        );

      const activeClients = activeClientsCount?.count || 0;
      const positivatedThisMonth = positivatedCount?.count || 0;
      const positivationRate = activeClients > 0 
        ? Math.round((positivatedThisMonth / activeClients) * 100) 
        : 0;

      // Só inclui vendedores que têm pelo menos 1 cliente ativo
      if (activeClients > 0) {
        sellersStats.push({
          sellerId: user.id,
          sellerName: `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email || user.id,
          activeClients,
          positivatedThisMonth,
          positivationRate
        });
      }
    }

    return sellersStats;
  }

  // ===== DELIVERY OPERATIONS =====

  async updateSalesCardDeliveryStatus(id: string, data: any): Promise<SalesCard> {
    const result = await db.execute(sql`
      UPDATE sales_cards 
      SET 
        delivery_status = ${data.deliveryStatus},
        delivery_completed_date = ${data.deliveryCompletedDate},
        delivery_failure_reason = ${data.deliveryFailureReason},
        delivery_notes = ${data.deliveryNotes},
        delivery_driver_id = ${data.deliveryDriverId},
        updated_at = NOW()
      WHERE id = ${id}
      RETURNING *
    `);
    return result.rows[0] as SalesCard;
  }

  async getSalesCardByTrackingCode(trackingCode: string): Promise<SalesCard | undefined> {
    const result = await db.execute(sql`
      SELECT * FROM sales_cards 
      WHERE tracking_code = ${trackingCode}
      LIMIT 1
    `);
    return result.rows[0] as SalesCard;
  }

  async getPendingDeliveries(): Promise<PendingDelivery[]> {
    // Retornar dados dos billings com latitude/longitude dos clientes cadastrados
    // PRIORIDADE: fantasy_name é CRÍTICO - sempre deve retornar nome fantasia
    const result = await db.execute(sql`
      SELECT DISTINCT ON (bp.id)
        bp.id,
        bp.invoice_number as "invoiceNumber",
        NULL as "omieOrderId",
        bp.order_number as "orderNumber",
        -- fantasy_name vazio ('') derrubava o nome do cliente na Gestão de Entregas.
        COALESCE(NULLIF(TRIM(c.fantasy_name), ''), NULLIF(TRIM(c.company_name), ''), NULLIF(TRIM(c.name), ''), NULLIF(TRIM(bp.customer_name), ''), 'Cliente sem nome cadastrado') as "customerName",
        COALESCE(c.name, '') as "customerRazaoSocial",
        bp.customer_document as "customerDocument",
        bp.created_at as "scheduledDate",
        bp.created_at as "invoiceDate",
        bp.sale_value as "saleValue",
        bp.products,
        bp.payment_method as "paymentMethod",
        bp.operation_type as "operationType",
        COALESCE(c.exclusive_vehicle, false) as "exclusiveVehicle",
        COALESCE(c.vehicle_types::text, '[]')::jsonb as "vehicleTypes",
        false as "isUrgent",
        c.delivery_weekdays as "deliveryWeekdays",
        COALESCE(c.latitude, NULL)::text as "customerLatitude",
        COALESCE(c.longitude, NULL)::text as "customerLongitude",
        COALESCE(c.address, '')::text as "customerAddress",
        COALESCE(c.city, '') as "customerCity",
        COALESCE(c.neighborhood, '') as "customerNeighborhood",
        COALESCE(c.receiving_weekdays, '[]'::jsonb) as "receivingWeekdays",
        COALESCE(c.delivery_time_slots, '[]'::jsonb) as "deliveryTimeSlots",
        COALESCE(c.delivery_saturday_time_slots, '[]'::jsonb) as "deliverySaturdayTimeSlots",
        COALESCE(c.average_delivery_time, 10) as "averageDeliveryTime",
        c.entrega_tempo_medio_seg as "entregaTempoMedioSeg",
        COALESCE(c.entregas_cronometradas, 0) as "entregasCronometradas",
        c.id as "customerId",
        c.weekdays as "customerWeekdays",
        bp.omie_instance_id as "omieInstanceId"
      FROM billing_pipeline bp
      LEFT JOIN customers c ON c.id = bp.customer_id
      WHERE bp.stage IN ('impresso', 'aguardando_rota', 'aguardando_rota_bsb', 'anapolis')
        AND NOT EXISTS (
          SELECT 1 FROM delivery_route_stops drs
          JOIN delivery_routes dr ON dr.id = drs.route_id
          WHERE drs.billing_id = bp.id
            AND drs.status NOT IN ('devolvida', 'cancelada', 'entregue')
            AND dr.route_date >= (now() AT TIME ZONE 'America/Sao_Paulo')::date
        )
      ORDER BY bp.id, bp.created_at DESC, bp.customer_name
    `);
    
    // Mapear billings para deliveries com customerId genérico
    return result.rows.map((row: any) => {
      // Extrair CPF/CNPJ do customer_document (removendo caracteres especiais)
      const docNumeros = row.customerDocument ? row.customerDocument.replace(/\D/g, '') : '';
      const isCnpj = docNumeros.length === 14;
      
      // Calcular dias de entrega automáticamente baseado no dia de rota (customerWeekdays)
      // Se o dia de rota é SEX, os dias de entrega são SEG e TER (próximos 2 dias úteis)
      let calculatedDeliveryDays: string[] = [];
      if (row.customerWeekdays) {
        calculatedDeliveryDays = calculateDeliveryDays(row.customerWeekdays) as string[];
      }
      
      return {
        id: row.id,
        invoiceNumber: row.invoiceNumber,
        omieOrderId: row.omieOrderId,
        orderNumber: row.orderNumber,
        customerId: row.customerId || ('billing-' + row.id),
        customerName: row.customerName,
        customerRazaoSocial: row.customerRazaoSocial || '',
        customerCpf: !isCnpj ? row.customerDocument : null,
        customerCnpj: isCnpj ? row.customerDocument : null,
        customerAddress: row.customerAddress || '',
        customerCity: row.customerCity || '',
        customerNeighborhood: row.customerNeighborhood || '',
        customerLatitude: row.customerLatitude ? parseFloat(row.customerLatitude) : null,
        customerLongitude: row.customerLongitude ? parseFloat(row.customerLongitude) : null,
        customerWeekdays: row.customerWeekdays || null,
        averageDeliveryTime: row.averageDeliveryTime || 10,
        entregaTempoMedioSeg: row.entregaTempoMedioSeg != null ? Number(row.entregaTempoMedioSeg) : null,
        entregasCronometradas: Number(row.entregasCronometradas || 0),
        exclusiveVehicle: row.exclusiveVehicle || false,
        vehicleTypes: this.parseJsonField(row.vehicleTypes, []),
        isUrgent: row.isUrgent || false,
        saleValue: row.saleValue,
        products: this.parseJsonField(row.products, []),
        scheduledDate: row.invoiceDate,
        completedDate: row.invoiceDate,
        paymentMethod: row.paymentMethod || '',
        operationType: row.operationType || '',
        receivingWeekdays: this.parseJsonField(row.receivingWeekdays, []),
        deliveryWeekdays: calculatedDeliveryDays.length > 0 ? calculatedDeliveryDays : this.parseJsonField(row.deliveryWeekdays, []),
        deliveryTimeSlots: this.parseJsonField(row.deliveryTimeSlots, []),
        deliverySaturdayTimeSlots: this.parseJsonField(row.deliverySaturdayTimeSlots, []),
        omieInstanceId: row.omieInstanceId || null,
      };
    });
  }

  // Helper method to safely parse JSON fields
  private parseJsonField(field: any, defaultValue: any = null): any {
    if (field === null || field === undefined) return defaultValue;
    if (typeof field === 'string') {
      try {
        return JSON.parse(field);
      } catch {
        return defaultValue;
      }
    }
    return field; // Already parsed or is the correct type
  }

  async createDeliveryHistory(data: any): Promise<any> {
    const result = await db.execute(sql`
      INSERT INTO delivery_history (
        sales_card_id, 
        invoice_number,
        customer_id,
        customer_name,
        driver_id,
        driver_name,
        vehicle_type,
        status, 
        check_in_time,
        check_out_time,
        delivery_duration,
        timestamp, 
        location, 
        notes
      )
      VALUES (
        ${data.salesCardId}, 
        ${data.invoiceNumber || null},
        ${data.customerId || null},
        ${data.customerName || null},
        ${data.driverId || null},
        ${data.driverName || null},
        ${data.vehicleType || null},
        ${data.status}, 
        ${data.checkInTime || null},
        ${data.checkOutTime || null},
        ${data.deliveryDuration || null},
        ${data.timestamp || agora()}, 
        ${data.location}, 
        ${data.notes}
      )
      RETURNING *
    `);
    return result.rows[0];
  }

  async getDeliveryHistory(salesCardId: string): Promise<any[]> {
    const result = await db.execute(sql`
      SELECT dh.*, dd.name as driver_name
      FROM delivery_history dh
      LEFT JOIN delivery_drivers dd ON dh.driver_id = dd.id
      WHERE dh.sales_card_id = ${salesCardId} 
      ORDER BY dh.timestamp DESC
    `);
    return result.rows;
  }

  async getDeliveryDrivers(): Promise<any[]> {
    const result = await db.execute(sql`
      SELECT 
        id,
        name,
        phone,
        vehicle_type as "vehicleType",
        license_plate as "licensePlate",
        is_active as "isActive",
        current_location as "currentLocation",
        created_at as "createdAt",
        updated_at as "updatedAt"
      FROM delivery_drivers
      ORDER BY name
    `);
    return result.rows;
  }

  async createDeliveryDriver(data: any): Promise<any> {
    const isActive = data.isActive !== undefined ? data.isActive : true;
    const result = await db.execute(sql`
      INSERT INTO delivery_drivers (name, phone, email, vehicle_type, license_plate, is_active, current_location)
      VALUES (${data.name}, ${data.phone ?? ''}, ${data.email ? String(data.email).toLowerCase().trim() : null}, ${data.vehicleType ?? null}, ${data.licensePlate ?? null}, ${isActive}, ${data.currentLocation || null})
      RETURNING 
        id,
        name,
        phone,
        email,
        vehicle_type as "vehicleType",
        license_plate as "licensePlate",
        is_active as "isActive",
        current_location as "currentLocation",
        created_at as "createdAt",
        updated_at as "updatedAt"
    `);
    return result.rows[0];
  }

  async updateDriverLocation(driverId: string, location: string): Promise<any> {
    const result = await db.execute(sql`
      UPDATE delivery_drivers 
      SET current_location = ${location}, updated_at = NOW() 
      WHERE id = ${driverId}
      RETURNING 
        id,
        name,
        phone,
        vehicle_type as "vehicleType",
        license_plate as "licensePlate",
        is_active as "isActive",
        current_location as "currentLocation",
        created_at as "createdAt",
        updated_at as "updatedAt"
    `);
    return result.rows[0];
  }

  // ===== SISTEMA DE VENDAS RECORRENTES =====

  // Criar próximo card de venda baseado na recorrência
  async createNextRecurringCard(parentCard: SalesCard): Promise<SalesCard> {
    // Buscar dados do cliente para usar weekdays e visitPeriodicity
    const [customer] = await db
      .select()
      .from(customers)
      .where(eq(customers.id, parentCard.customerId));

    if (!customer) {
      throw new Error('Cliente não encontrado');
    }

    let nextDate: Date;
    let derivedRouteDay: string;

    // Usar o módulo de agendamento centralizado se cliente tiver weekdays e visitPeriodicity
    if (customer.weekdays && customer.visitPeriodicity) {
      const { calculateNextVisitDate } = await import('@shared/visitSchedule');
      
      let parsedWeekdays: string[] = [];
      try {
        parsedWeekdays = typeof customer.weekdays === 'string' 
          ? JSON.parse(customer.weekdays) 
          : customer.weekdays;
      } catch (e) {
        console.error('Erro ao parsear weekdays:', e);
        parsedWeekdays = [];
      }

      if (parsedWeekdays.length > 0) {
        const result = calculateNextVisitDate({
          weekdays: parsedWeekdays as any[],
          periodicity: customer.visitPeriodicity as any,
          lastCompletedDate: parentCard.completedDate || parentCard.scheduledDate
        });
        nextDate = result.nextDate;
        
        // Derivar routeDay da data calculada
        const dayOfWeek = nextDate.getDay();
        const weekdayNames = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sab'];
        derivedRouteDay = weekdayNames[dayOfWeek];
      } else {
        // Fallback para lógica antiga se weekdays não estiver configurado
        nextDate = this.calculateNextScheduledDate(
          parentCard.scheduledDate,
          parentCard.routeDay,
          parentCard.recurrenceType
        );
        derivedRouteDay = parentCard.routeDay;
      }
    } else {
      // Fallback para lógica antiga se cliente não tiver novos campos
      nextDate = this.calculateNextScheduledDate(
        parentCard.scheduledDate,
        parentCard.routeDay,
        parentCard.recurrenceType
      );
      derivedRouteDay = parentCard.routeDay;
    }

    const nextCard = {
      customerId: parentCard.customerId,
      sellerId: parentCard.sellerId,
      scheduledDate: nextDate,
      status: 'pending' as const,
      products: parentCard.products,
      routeDay: derivedRouteDay,
      recurrenceType: parentCard.recurrenceType,
      isRecurring: parentCard.isRecurring,
      parentCardId: parentCard.id,
      saleValue: parentCard.saleValue,
      notes: `Card recorrente gerado automaticamente a partir do card ${parentCard.id}`
    };

    const [createdCard] = await db.insert(salesCards).values({
      customerId: nextCard.customerId,
      sellerId: nextCard.sellerId,
      scheduledDate: nextCard.scheduledDate,
      attendanceStartDate: dataCalendario(hojeBR()), // Data de início de atendimento = data de criação
      status: nextCard.status,
      products: nextCard.products,
      routeDay: nextCard.routeDay,
      recurrenceType: nextCard.recurrenceType,
      isRecurring: nextCard.isRecurring,
      parentCardId: nextCard.parentCardId,
      saleValue: nextCard.saleValue,
      notes: nextCard.notes
    }).returning();

    // Atualizar card pai com referência ao próximo card
    await db.update(salesCards)
      .set({ nextCardId: createdCard.id, updatedAt: agora() })
      .where(eq(salesCards.id, parentCard.id));

    return createdCard;
  }

  // Calcular próxima data baseada na recorrência
  private calculateNextScheduledDate(
    currentDate: Date,
    routeDay: string,
    recurrenceType: string
  ): Date {
    const dayMap = {
      'domingo': 0, 'segunda': 1, 'terca': 2, 'quarta': 3,
      'quinta': 4, 'sexta': 5, 'sabado': 6
    };

    const targetDayOfWeek = dayMap[routeDay as keyof typeof dayMap];
    const nextDate = new Date(currentDate);

    // Adicionar intervalo baseado no tipo de recorrência
    switch (recurrenceType) {
      case 'semanal':
        nextDate.setDate(nextDate.getDate() + 7);
        break;
      case 'quinzenal':
        nextDate.setDate(nextDate.getDate() + 14);
        break;
      case 'trisemanal':
        nextDate.setDate(nextDate.getDate() + 21);
        break;
      case 'mensal':
        nextDate.setMonth(nextDate.getMonth() + 1);
        break;
      default:
        nextDate.setDate(nextDate.getDate() + 7); // Padrão semanal
    }

    // Ajustar para o dia da semana correto
    const currentDayOfWeek = nextDate.getDay();
    const daysUntilTarget = (targetDayOfWeek - currentDayOfWeek + 7) % 7;
    nextDate.setDate(nextDate.getDate() + daysUntilTarget);

    return nextDate;
  }

  // Processar cards não atendidos e enviar para telemarketing
  async processOverdueCards(): Promise<{
    processedCount: number;
    sentToTelemarketing: number;
    transferred: number;
    errors: string[];
  }> {
    try {
      const today = dataCalendario(hojeBR());
      today.setHours(0, 0, 0, 0);
      
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);

      // Buscar cards pendentes que deveriam ter sido atendidos ontem
      const overdueCards = await db
        .select()
        .from(salesCards)
        .where(
          and(
            eq(salesCards.status, 'pending'),
            gte(salesCards.scheduledDate, yesterday),
            lte(salesCards.scheduledDate, today)
          )
        );

      // Buscar cards de telemarketing não atendidos ontem
      const overdueTelemarketingCards = await db
        .select()
        .from(salesCards)
        .where(
          and(
            eq(salesCards.status, 'telemarketing'),
            gte(salesCards.scheduledDate, yesterday),
            lte(salesCards.scheduledDate, today)
          )
        );

      let processedCount = 0;
      let sentToTelemarketing = 0;
      let transferred = 0;
      const errors: string[] = [];

      // Processar cards normais para telemarketing (primeira tentativa)
      for (const card of overdueCards) {
        try {
          // Atribuir ao próximo atendente de telemarketing
          const assignedAgent = await this.getNextTelemarketingAgent();
          
          if (assignedAgent) {
            // Adicionar prefixo RESGATE ao nome do cliente
            const customer = await this.getCustomer(card.customerId);
            const newNotes = `RESGATE - ${customer?.name || 'Cliente'}\n${card.notes || ''}`;

            await db.update(salesCards)
              .set({
                status: 'telemarketing',
                telemarketingAssignedTo: assignedAgent.id,
                telemarketingDate: dataCalendario(hojeBR()),
                scheduledDate: today,
                notes: newNotes,
                updatedAt: agora()
              })
              .where(eq(salesCards.id, card.id));

            sentToTelemarketing++;
          } else {
            errors.push(`Nenhum atendente de telemarketing disponível para o card ${card.id}`);
          }

          processedCount++;
        } catch (error: any) {
          errors.push(`Erro ao processar card ${card.id}: ${error.message}`);
        }
      }

      // Processar cards de telemarketing não atendidos (segunda tentativa = transferir cliente)
      for (const card of overdueTelemarketingCards) {
        try {
          if (card.telemarketingAssignedTo) {
            const customer = await this.getCustomer(card.customerId);
            
            // Alterar prefixo para TRANSFERIDO
            const newNotes = card.notes?.replace('RESGATE', 'TRANSFERIDO') || `TRANSFERIDO - ${customer?.name || 'Cliente'}`;
            
            // Transferir cliente definitivamente para o atendente de telemarketing
            await this.updateCustomer(card.customerId, {
              sellerId: card.telemarketingAssignedTo // Atendente de telemarketing vira o novo vendedor
            });

            // Atualizar card
            await db.update(salesCards)
              .set({
                status: 'transferred',
                sellerId: card.telemarketingAssignedTo, // Atendente vira novo vendedor do card
                scheduledDate: today,
                notes: newNotes,
                updatedAt: agora()
              })
              .where(eq(salesCards.id, card.id));

            transferred++;
          }

          processedCount++;
        } catch (error: any) {
          errors.push(`Erro ao transferir card ${card.id}: ${error.message}`);
        }
      }

      return {
        processedCount,
        sentToTelemarketing,
        transferred,
        errors
      };

    } catch (error) {
      console.error('Erro ao processar cards em atraso:', error);
      throw error;
    }
  }

  // Obter próximo agente de telemarketing na fila (round-robin)
  async getNextTelemarketingAgent(): Promise<any> {
    try {
      // Buscar agentes ativos ordenados por última atribuição
      const agents = await db.execute(sql`
        SELECT * FROM telemarketing_agents 
        WHERE is_active = true 
        AND (current_cards_count < max_cards_per_day OR max_cards_per_day IS NULL)
        ORDER BY COALESCE(last_assigned_at, '1900-01-01'::timestamp) ASC, created_at ASC
        LIMIT 1
      `);

      if (agents.rows.length === 0) {
        return null;
      }

      const agent = agents.rows[0];

      // Atualizar contadores do agente
      await db.execute(sql`
        UPDATE telemarketing_agents 
        SET 
          current_cards_count = current_cards_count + 1,
          last_assigned_at = NOW(),
          updated_at = NOW()
        WHERE id = ${agent.id}
      `);

      return agent;
    } catch (error) {
      console.error('Erro ao obter próximo agente de telemarketing:', error);
      return null;
    }
  }

  // Finalizar card de venda e criar próximo (se recorrente)
  async completeRecurringSalesCard(cardId: string, outcome: 'sale' | 'no_sale', saleValue?: number): Promise<{
    completedCard: SalesCard;
    nextCard?: SalesCard;
  }> {
    const card = await this.getSalesCard(cardId);
    if (!card) {
      throw new Error('Sales card not found');
    }

    // Marcar card como completed
    const [completedCard] = await db.update(salesCards)
      .set({
        status: 'completed',
        completedDate: agora(),
        saleValue: outcome === 'sale' ? (saleValue ? saleValue.toString() : card.saleValue) : null,
        updatedAt: agora()
      } as any)
      .where(eq(salesCards.id, cardId))
      .returning();

    let nextCard: SalesCard | undefined;

    // Se foi venda e card é recorrente, criar próximo card
    if (outcome === 'sale' && card.isRecurring) {
      nextCard = await this.createNextRecurringCard(completedCard);
    }

    return {
      completedCard,
      nextCard
    };
  }

  // System settings methods
  async getSystemSettings(): Promise<any[]> {
    return await db.select().from(systemSettings);
  }

  async upsertSystemSetting(setting: any): Promise<any> {
    const [result] = await db
      .insert(systemSettings)
      .values(setting)
      .onConflictDoUpdate({
        target: systemSettings.key,
        set: {
          value: setting.value,
          description: setting.description,
          updatedBy: setting.updatedBy,
          updatedAt: agora(),
        },
      })
      .returning();
    return result;
  }

  async getSalesCardById(id: string): Promise<SalesCardWithRelations | undefined> {
    const result = await db
      .select()
      .from(salesCards)
      .leftJoin(customers, eq(salesCards.customerId, customers.id))
      .leftJoin(users, eq(salesCards.sellerId, users.id))
      .where(eq(salesCards.id, id));

    if (result.length === 0 || !result[0].sales_cards) return undefined;

    const row = result[0];
    return {
      ...(row.sales_cards || {}),
      customer: row.customers,
      seller: row.users,
    } as SalesCardWithRelations;
  }

  // Location operations
  async getLocations(): Promise<Location[]> {
    return await db.select().from(locations).where(eq(locations.isActive, true)).orderBy(locations.fantasyName);
  }

  async getLocation(id: string): Promise<Location | undefined> {
    const [location] = await db.select().from(locations).where(eq(locations.id, id));
    return location;
  }

  async createLocation(location: InsertLocation): Promise<Location> {
    const [newLocation] = await db.insert(locations).values(location).returning();
    return newLocation;
  }

  async updateLocation(id: string, location: Partial<InsertLocation>): Promise<Location> {
    const [updatedLocation] = await db
      .update(locations)
      .set({ ...location, updatedAt: agora() })
      .where(eq(locations.id, id))
      .returning();
    return updatedLocation;
  }

  async deleteLocation(id: string): Promise<void> {
    await db.update(locations).set({ isActive: false }).where(eq(locations.id, id));
  }

  async getLocationByCpfCnpj(cpfCnpj: string): Promise<Location | undefined> {
    const [location] = await db.select().from(locations).where(eq(locations.cpfCnpj, cpfCnpj));
    return location;
  }

  async bulkCreateLocations(locationsData: InsertLocation[]): Promise<Location[]> {
    try {
      // Inserir todas as localizações em uma única operação
      const insertedLocations = await db.insert(locations).values(locationsData).returning();
      return insertedLocations;
    } catch (error) {
      console.error('Erro ao inserir localizações em lote:', error);
      throw error;
    }
  }

  // Atualizar coordenadas dos clientes baseado nas localizações cadastradas
  async updateCustomerCoordinatesFromLocations(): Promise<{ updated: number; matched: number; total: number }> {
    try {
      // Buscar todas as localizações ativas
      const allLocations = await db.select().from(locations).where(eq(locations.isActive, true));
      
      let updated = 0;
      let matched = 0;
      
      for (const location of allLocations) {
        // Buscar clientes que tenham o mesmo CPF/CNPJ
        const matchingCustomers = await db
          .select()
          .from(customers)
          .where(
            and(
              eq(customers.isActive, true),
              or(
                eq(customers.cpf, location.cpfCnpj),
                eq(customers.cnpj, location.cpfCnpj)
              )
            )
          );

        matched += matchingCustomers.length;

        // Atualizar coordenadas dos clientes encontrados
        for (const customer of matchingCustomers) {
          await db
            .update(customers)
            .set({
              latitude: location.latitude,
              longitude: location.longitude,
              updatedAt: agora()
            })
            .where(eq(customers.id, customer.id));
          
          updated++;
        }
      }

      return {
        updated,
        matched,
        total: allLocations.length
      };
    } catch (error) {
      console.error('Erro ao atualizar coordenadas dos clientes:', error);
      throw error;
    }
  }

  // Sales Goals operations
  async getSalesGoals(sellerId?: string, month?: number, year?: number): Promise<SalesGoal[]> {
    const conditions = [];

    if (sellerId) {
      conditions.push(eq(salesGoals.sellerId, sellerId));
    }
    if (month) {
      conditions.push(eq(salesGoals.month, month));
    }
    if (year) {
      conditions.push(eq(salesGoals.year, year));
    }
    
    const baseQuery = db.select().from(salesGoals);
    const queryWithConditions = conditions.length > 0 ? 
      baseQuery.where(and(...conditions)) : 
      baseQuery;

    return await queryWithConditions.orderBy(desc(salesGoals.year), desc(salesGoals.month));
  }

  async getSalesGoal(id: string): Promise<SalesGoal | undefined> {
    const [goal] = await db.select().from(salesGoals).where(eq(salesGoals.id, id));
    return goal;
  }

  async getSalesGoalBySeller(sellerId: string, month: number, year: number): Promise<SalesGoal | undefined> {
    const [goal] = await db.select().from(salesGoals)
      .where(and(
        eq(salesGoals.sellerId, sellerId),
        eq(salesGoals.month, month),
        eq(salesGoals.year, year)
      ));
    return goal;
  }

  async createSalesGoal(goalData: InsertSalesGoal): Promise<SalesGoal> {
    const [goal] = await db.insert(salesGoals).values(goalData).returning();
    return goal;
  }

  async updateSalesGoal(id: string, goalData: Partial<InsertSalesGoal>): Promise<SalesGoal> {
    const [goal] = await db.update(salesGoals)
      .set({ ...goalData, updatedAt: sql`now()` })
      .where(eq(salesGoals.id, id))
      .returning();
    if (!goal) {
      throw new Error('Meta não encontrada');
    }
    return goal;
  }

  async deleteSalesGoal(id: string): Promise<void> {
    await db.delete(salesGoals).where(eq(salesGoals.id, id));
  }

  // Sales Metrics operations
  async getSalesMetrics(sellerId?: string, month?: number, year?: number): Promise<any> {
    try {
      console.log(`📊 getSalesMetrics chamado:`, { sellerId, month, year });
      console.log(`  Verificando tabela billings:`, { 
        definida: !!billings,
        tipo: typeof billings,
        keys: billings ? Object.keys(billings).slice(0, 5) : 'undefined'
      });
      
      // Usar timezone de Brasília (UTC-3)
      const currentDate = dataCalendario(hojeBR());
      
      const targetMonth = month || (currentDate.getMonth() + 1);
      const targetYear = year || currentDate.getFullYear();
      
      console.log(`  📅 Data atual (Brasília):`, currentDate.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }));
      
      // ✅ CORREÇÃO: sellerId é o UUID do usuário do sistema
      // - Para billings: usar TODOS os omieVendorCodes (códigos de todas as instâncias Omie)
      // - Para customers: usar o UUID diretamente (seller_id agora é o ID real do usuário)
      let allVendorCodes: string[] = [];
      const userSellerId = sellerId;
      
      if (sellerId) {
        const userResult = await db.execute(sql`
          SELECT omie_vendor_code, omie_vendor_codes FROM users WHERE id = ${sellerId}
        `);
        if (userResult.rows.length > 0) {
          const row = userResult.rows[0] as any;
          if (row.omie_vendor_codes && typeof row.omie_vendor_codes === 'object') {
            allVendorCodes = Object.values(row.omie_vendor_codes).filter((v: any) => v) as string[];
          }
          if (allVendorCodes.length === 0 && row.omie_vendor_code) {
            allVendorCodes = [row.omie_vendor_code as string];
          }
        }
      }
      
      // Build ALL possible seller ID formats used across instances:
      // - customers.seller_id uses 'omie-vendor-{code}' format (one per instance)
      // - billings.seller_id uses raw numeric code (from fetchSellerData) OR 'omie-vendor-{code}' (from syncVendors cache)
      const allSellerUserIds = [...new Set([
        userSellerId,
        ...allVendorCodes.map(code => `omie-vendor-${code}`)
      ].filter(Boolean))] as string[];
      
      const allBillingSellerIds = [...new Set([
        ...allVendorCodes,
        ...allVendorCodes.map(code => `omie-vendor-${code}`)
      ].filter(Boolean))] as string[];
      
      const omieVendorCode = allVendorCodes.length > 0 ? allVendorCodes[0] : undefined;
      console.log(`  IDs resolvidos:`, { userSellerId, allVendorCodes, allSellerUserIds, allBillingSellerIds });
      
      // Feriados nacionais brasileiros (formato: 'YYYY-MM-DD')
      const nationalHolidays = new Set([
        // 2025
        '2025-01-01', // Ano Novo
        '2025-02-24', // Carnaval (segunda)
        '2025-02-25', // Carnaval (terça)
        '2025-04-18', // Paixão de Cristo
        '2025-04-21', // Tiradentes
        '2025-05-01', // Dia do Trabalho
        '2025-06-19', // Corpus Christi
        '2025-09-07', // Independência
        '2025-10-12', // Nossa Senhora Aparecida
        '2025-11-02', // Finados
        '2025-11-15', // Proclamação da República
        '2025-11-20', // Consciência Negra
        '2025-12-25', // Natal
        // 2026 (adicionar conforme necessário)
        '2026-01-01',
        '2026-02-16',
        '2026-02-17',
        '2026-04-03',
        '2026-04-21',
        '2026-05-01',
        '2026-06-04',
        '2026-09-07',
        '2026-10-12',
        '2026-11-02',
        '2026-11-15',
        '2026-11-20',
        '2026-12-25'
      ]);
      
      // Calcular dias úteis do mês (segunda a sexta, excluindo sábados, domingos e feriados)
      const daysInMonth = new Date(targetYear, targetMonth, 0).getDate();
      const workingDays = [];
      
      for (let day = 1; day <= daysInMonth; day++) {
        const date = new Date(targetYear, targetMonth - 1, day);
        const dayOfWeek = date.getDay(); // 0=domingo, 1=segunda, ..., 6=sábado
        const dateStr = `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        
        // Incluir apenas segunda (1) a sexta (5), excluindo sábados (6), domingos (0) e feriados
        if (dayOfWeek >= 1 && dayOfWeek <= 5 && !nationalHolidays.has(dateStr)) {
          workingDays.push(date);
        }
      }
      
      const workingDaysInMonth = workingDays.length;
      const workingDaysElapsed = workingDays.filter(date => date <= currentDate).length;
      
      console.log(`  📆 DIAS ÚTEIS:`, {
        mes: `${targetMonth}/${targetYear}`,
        totalDiasUteis: workingDaysInMonth,
        diasDecorridos: workingDaysElapsed,
        diaAtual: currentDate.getDate()
      });
      
      // Data range for the month
      const startOfMonth = new Date(targetYear, targetMonth - 1, 1);
      const endOfMonth = new Date(targetYear, targetMonth, 0, 23, 59, 59);
      
      // IMPORTANTE: Se estivermos no mês atual, buscar apenas até a data atual
      // Caso contrário, buscar até o final do mês
      const isCurrentMonth = currentDate.getMonth() === (targetMonth - 1) && currentDate.getFullYear() === targetYear;
      const searchEndDate = isCurrentMonth ? currentDate : endOfMonth;
      
      // === 1. POSITIVAÇÃO: Clientes únicos que tiveram venda no mês (via faturamentos) ===
      // Buscar faturamentos do mês usando SQL raw para evitar problemas do Drizzle
      console.log(`  Buscando faturamentos para:`, { 
        omieVendorCode, 
        startOfMonth, 
        searchEndDate,
        isCurrentMonth,
        note: isCurrentMonth ? 'Usando data atual como limite' : 'Usando fim do mês como limite'
      });
      console.log(`  Tipo de omieVendorCode:`, typeof omieVendorCode, 'Valor:', omieVendorCode);
      
      let monthBillings: { rows: any[] } = { rows: [] };
      
      const startStr = `${targetYear}-${String(targetMonth).padStart(2, '0')}-01`;
      const endD = isCurrentMonth ? currentDate : endOfMonth;
      const endStr = `${endD.getFullYear()}-${String(endD.getMonth() + 1).padStart(2, '0')}-${String(endD.getDate()).padStart(2, '0')}`;
      
      const billingDateFilter = sql`
        b.invoice_date >= ${startStr}::date
        AND b.invoice_date <= ${endStr}::date + interval '1 day' - interval '1 second'
        AND b.invoice_status = '100'
        AND b.is_cancelled = false
        AND b.billing_type = 'venda'
        AND b.cfop IN ('5.101','5101','5.102','5102','6.101','6101','6.102','6102')
      `;
      
      if (userSellerId) {
        monthBillings = await db.execute(sql`
          SELECT id, customer_document, cfop, total_value, seller_id, billing_type, omie_instance_id FROM (
            SELECT b.id, b.customer_document, b.cfop, b.total_value, b.seller_id, b.billing_type, b.omie_instance_id
            FROM billings b
            INNER JOIN customers c ON c.id = CONCAT('omie-client-', b.omie_customer_code)
            WHERE ${billingDateFilter}
              AND c.seller_id IN (${sql.join(allSellerUserIds.map(id => sql`${id}`), sql`, `)})
            ${allBillingSellerIds.length > 0 ? sql`
            UNION
            SELECT b.id, b.customer_document, b.cfop, b.total_value, b.seller_id, b.billing_type, b.omie_instance_id
            FROM billings b
            WHERE ${billingDateFilter}
              AND b.seller_id IN (${sql.join(allBillingSellerIds.map(c => sql`${c}`), sql`, `)})
            ` : sql``}
          ) combined
        `);
        console.log(`  🔗 Billings encontrados: ${monthBillings.rows.length} (via omie_customer_code + direct seller_id)`);
      } else {
        monthBillings = await db.execute(sql`
          SELECT id, customer_document, cfop, total_value, seller_id, billing_type, omie_instance_id
          FROM billings b
          WHERE ${billingDateFilter}
        `);
      }
      
      console.log(`  ✅ Faturamentos encontrados: ${monthBillings.rows.length}`);
      if (monthBillings.rows.length > 0) {
        console.log(`    Amostra (3 primeiros):`, monthBillings.rows.slice(0, 3).map((r: any) => ({
          seller_id: r.seller_id,
          total_value: r.total_value,
          cfop: r.cfop
        })));
      }

      // Clientes únicos positivados (que tiveram venda)
      const uniqueCustomers = new Set(monthBillings.rows.map((b: any) => b.customer_document));
      const positivatedCustomers = uniqueCustomers.size;
      const _docsComVenda = new Set<string>(Array.from(uniqueCustomers).map((d: any) => String(d || '').replace(/\D/g, '')).filter(Boolean));

      // Total de clientes ativos na carteira do vendedor
      // ✅ CORREÇÃO: Usar tabela activeCustomers que é a fonte de verdade para clientes ativos
      let totalCustomersInRoute = 0;
      if (userSellerId) {
        const routeCustomersResult = await db.execute(sql`
          SELECT DISTINCT ac.customer_id, c.cnpj, c.cpf,
                 (c.service_start_date IS NOT NULL AND c.service_start_date::date > ${endStr}::date) AS quar
          FROM active_customers ac
          INNER JOIN customers c ON ac.customer_id = c.id
          WHERE c.seller_id = ${userSellerId}
            AND ac.is_active = true
        `);
        // 🔒 Quarentena (início do fornecimento depois da data de referência: hoje no mês corrente,
        // último dia do mês nos meses passados) SEM venda no mês: fora da carteira de positivação.
        // Quem está em quarentena mas já comprou conta normalmente.
        totalCustomersInRoute = (routeCustomersResult.rows as any[]).filter((r: any) => {
          if (r.quar !== true) return true;
          const d1 = String(r.cnpj || '').replace(/\D/g, ''); const d2 = String(r.cpf || '').replace(/\D/g, '');
          return (d1 && _docsComVenda.has(d1)) || (d2 && _docsComVenda.has(d2));
        }).length;
        console.log(`  👥 CLIENTES NA CARTEIRA (activeCustomers):`, {
          sellerId: userSellerId,
          total: totalCustomersInRoute,
          positivados: positivatedCustomers
        });
      }

      const positivationRate = totalCustomersInRoute > 0 
        ? (positivatedCustomers / totalCustomersInRoute) * 100 
        : 0;

      // === 2. VENDAS: Apenas CFOPs 5102 e 6102 são vendas reais ===
      // CFOP 5102: Venda de Mercadoria Adquirida (intra-estado)
      // CFOP 6102: Venda de Mercadoria Adquirida (inter-estado)
      // O filtro já foi aplicado no SQL acima (billingDateFilter inclui cfop IN ('5102','5.102','6102','6.102'))
      const validBillings = monthBillings.rows;
      
      console.log(`  🔍 FATURAMENTOS VÁLIDOS (CFOP 5102/6102):`, {
        total: validBillings.length,
        cfops: [...new Set(validBillings.map((b: any) => b.cfop))],
      });

      const totalRevenue = validBillings.reduce((sum: number, billing: any) => {
        const value = parseFloat(billing.total_value?.toString() || '0');
        return sum + (isNaN(value) ? 0 : value);
      }, 0);

      const revenueByInstance: Record<string, number> = {};
      for (const billing of validBillings) {
        const instId = billing.omie_instance_id || 'unknown';
        const value = parseFloat(billing.total_value?.toString() || '0');
        if (!isNaN(value)) {
          revenueByInstance[instId] = (revenueByInstance[instId] || 0) + value;
        }
      }

      const dailyAverageRevenue = workingDaysElapsed > 0 ? totalRevenue / workingDaysElapsed : 0;
      const revenueProjection = dailyAverageRevenue * workingDaysInMonth;
      
      console.log(`  💰 FATURAMENTO:`, {
        totalRevenue: totalRevenue.toFixed(2),
        validBillings: validBillings.length,
        dailyAverage: dailyAverageRevenue.toFixed(2),
        projection: revenueProjection.toFixed(2),
        byInstance: revenueByInstance
      });

      // === 3. DÉBITO VENCIDO: Soma dos débitos vencidos / Projeção de faturamento ===
      let overdueDebtRatio = 0;
      let totalOverdueDebt = 0; // Valor absoluto do débito vencido
      
      // ✅ CORREÇÃO: Usar userSellerId (UUID do usuário) para buscar débitos via customers
      if (userSellerId) {
        // Débitos vencidos da carteira — fonte 2.0 (Contas a Receber), NAO mais overdue_debts (Omie desligado).
        const overdueDebtsResult = await db.execute(sql`
          SELECT
            r.customer_document AS client_document,
            (r.amount - coalesce(r.amount_paid, 0)) AS total_amount
          FROM receivables r
          INNER JOIN customers c ON (
            regexp_replace(coalesce(r.customer_document, ''), '[^0-9]', '', 'g') =
            regexp_replace(COALESCE(c.cpf, c.cnpj, ''), '[^0-9]', '', 'g')
          )
          WHERE c.seller_id = ${userSellerId}
            AND coalesce(c.is_active, true) = true
            AND ${whereDebitoVivoSql('r')}
        `);

        totalOverdueDebt = overdueDebtsResult.rows.reduce((sum: number, debt: any) => {
          const value = parseFloat(debt.total_amount?.toString() || '0');
          return sum + (isNaN(value) ? 0 : value);
        }, 0);

        if (totalOverdueDebt > 0 && revenueProjection > 0) {
          overdueDebtRatio = (totalOverdueDebt / revenueProjection) * 100;
        }
        
        console.log(`  📉 DÉBITO VENCIDO:`, {
          totalOverdueDebt: totalOverdueDebt.toFixed(2),
          revenueProjection: revenueProjection.toFixed(2),
          overdueDebtRatio: overdueDebtRatio.toFixed(2) + '%',
          overdueDebtsCount: overdueDebtsResult.rows.length,
          formula: `${totalOverdueDebt.toFixed(2)} / ${revenueProjection.toFixed(2)} * 100`
        });
      }

      // === 4. META DE ATENDIMENTO: Média do percentual de visitas completadas vs agendadas ===
      // Calcular baseado em daily_routes (visitas agendadas) e route_checkpoints (visitas completadas)
      
      // Construir condições de filtro
      const routeConditions = [
        gte(dailyRoutes.routeDate, startOfMonth),
        lte(dailyRoutes.routeDate, endOfMonth),
        lte(dailyRoutes.routeDate, currentDate) // Apenas rotas até hoje
      ];
      
      // Adicionar filtro de seller apenas se especificado
      // ✅ CORREÇÃO: Usar userSellerId (UUID) para filtrar rotas
      if (userSellerId) {
        routeConditions.push(eq(dailyRoutes.sellerId, userSellerId));
      }
      
      // Buscar todas as rotas diárias do mês (apenas dias já decorridos)
      const routes = await db.select({
        id: dailyRoutes.id,
        routeDate: dailyRoutes.routeDate,
        optimizedOrder: dailyRoutes.optimizedOrder,
        totalVisits: dailyRoutes.totalVisits
      })
      .from(dailyRoutes)
      .where(and(...routeConditions))
      .orderBy(desc(dailyRoutes.routeDate));

      const dailyServiceRates: number[] = [];
      
      // Para cada rota do mês (apenas dias já decorridos), calcular o percentual de atendimento
      for (const route of routes) {
        const visitIdsArray = (route.optimizedOrder as string[] | null) || [];
        const scheduledVisits = visitIdsArray.length;
        
        if (scheduledVisits === 0) continue;
        
        // Contar visitas completadas (checkpoints com check_out)
        const checkpoints = await db.select({
          id: routeCheckpoints.id
        })
        .from(routeCheckpoints)
        .where(
          and(
            eq(routeCheckpoints.dailyRouteId, route.id),
            eq(routeCheckpoints.checkpointType, 'check_out')
          )
        );
        
        const completedVisits = checkpoints.length;
        const dayServiceRate = (completedVisits / scheduledVisits) * 100;
        dailyServiceRates.push(dayServiceRate);
      }

      // Média dos percentuais diários (apenas dias com rotas)
      const serviceRate = dailyServiceRates.length > 0
        ? dailyServiceRates.reduce((sum, rate) => sum + rate, 0) / dailyServiceRates.length
        : 0;
      
      console.log(`  📈 ATENDIMENTO (RH):`, {
        totalRoutes: routes.length,
        daysWithData: dailyServiceRates.length,
        dailyRates: dailyServiceRates.map(r => r.toFixed(1) + '%').join(', '),
        serviceRate: serviceRate.toFixed(2) + '%'
      });

      console.log(`  📊 RESUMO FINAL:`, {
        sellerId: userSellerId,
        omieVendorCode: omieVendorCode,
        positivationRate: positivationRate.toFixed(2) + '%',
        totalRevenue: totalRevenue.toFixed(2),
        revenueProjection: revenueProjection.toFixed(2),
        overdueDebtRatio: overdueDebtRatio.toFixed(2) + '%',
        serviceRate: serviceRate.toFixed(2) + '%'
      });

      return {
        positivationRate,
        totalRevenue,
        revenueByInstance,
        revenueProjection,
        overdueDebtRatio,
        totalOverdueDebt,
        serviceRate,
        workingDaysInMonth,
        workingDaysElapsed,
        positivatedCustomers,
        totalCustomersInRoute,
        dailyAverageRevenue,
        totalBillings: monthBillings.rows.length,
        validBillings: validBillings.length
      };
    } catch (error) {
      console.error('Erro ao calcular métricas de vendas:', error);
      throw error;
    }
  }

  // Billing operations
  async getBillings(sellerId?: string): Promise<Billing[]> {
    const conditions = [eq(billings.isCancelled, false)];
    if (sellerId) {
      conditions.push(eq(billings.sellerId, sellerId));
    }
    
    const result = await db.select({
      id: billings.id,
      omieInvoiceId: billings.omieInvoiceId,
      invoiceNumber: billings.invoiceNumber,
      customerFantasyName: billings.customerFantasyName,
      billingType: billings.billingType,
      totalValue: billings.totalValue,
      invoiceDate: billings.invoiceDate,
      sellerId: billings.sellerId,
      sellerName: billings.sellerName,
      paymentMethod: billings.paymentMethod,
      dueDate: billings.dueDate,
      omieCustomerCode: billings.omieCustomerCode,
      customerDocument: billings.customerDocument,
      invoiceStatus: billings.invoiceStatus,
      createdAt: billings.createdAt,
      updatedAt: billings.updatedAt,
      cfop: billings.cfop,
      invoiceStage: billings.invoiceStage,
      omieOrderId: billings.omieOrderId,
      orderNumber: billings.orderNumber,
      orderDate: billings.orderDate,
      vendorCode: billings.vendorCode,
      stageName: billings.stageName,
      isCancelled: billings.isCancelled,
      isUrgent: billings.isUrgent,
      exclusiveVehicle: billings.exclusiveVehicle,
      vehicleTypes: billings.vehicleTypes,
      deliveryWeekdays: billings.deliveryWeekdays,
      deliveryTimeSlots: billings.deliveryTimeSlots,
      deliverySaturdayTimeSlots: billings.deliverySaturdayTimeSlots,
      omieInstanceId: billings.omieInstanceId,
    })
      .from(billings)
      .where(and(...conditions))
      .orderBy(desc(billings.invoiceDate));
    return result as Billing[];
  }

  async getBilling(id: string): Promise<Billing | undefined> {
    const [billing] = await db
      .select()
      .from(billings)
      .where(eq(billings.id, id));
    return billing;
  }

  async getBillingByOmieId(omieInvoiceId: string): Promise<Billing | undefined> {
    const [billing] = await db
      .select()
      .from(billings)
      .where(eq(billings.omieInvoiceId, omieInvoiceId));
    return billing;
  }

  async getBillingByOrderId(omieOrderId: string): Promise<Billing | undefined> {
    const [billing] = await db
      .select()
      .from(billings)
      .where(eq(billings.omieOrderId, omieOrderId));
    return billing;
  }

  async getBillingByInvoiceNumber(invoiceNumber: string): Promise<Billing | undefined> {
    const [billing] = await db
      .select()
      .from(billings)
      .where(eq(billings.invoiceNumber, invoiceNumber));
    return billing;
  }

  async getAllBillings(): Promise<Billing[]> {
    const result = await db
      .select()
      .from(billings)
      .orderBy(desc(billings.invoiceDate));
    return result;
  }

  async createBilling(billing: InsertBilling): Promise<Billing> {
    const [newBilling] = await db
      .insert(billings)
      .values(billing as any)
      .returning();
    return newBilling;
  }

  async updateBilling(id: string, billing: Partial<InsertBilling>): Promise<Billing> {
    const [updatedBilling] = await db
      .update(billings)
      .set({ ...billing as any, updatedAt: agora() })
      .where(eq(billings.id, id))
      .returning();
    return updatedBilling;
  }

  async updateBillingUrgency(id: string, isUrgent: boolean): Promise<Billing> {
    const [updatedBilling] = await db
      .update(billings)
      .set({ isUrgent, updatedAt: agora() })
      .where(eq(billings.id, id))
      .returning();
    
    if (!updatedBilling) {
      throw new Error(`Billing with id ${id} not found`);
    }
    
    return updatedBilling;
  }

  async deleteBilling(id: string): Promise<void> {
    await db
      .delete(billings)
      .where(eq(billings.id, id));
  }

  async resetAllBillings(): Promise<{ deleted: number }> {
    console.log('🗑️ Removendo todos os faturamentos para sincronização total...');
    const result = await db.delete(billings).returning({ id: billings.id });
    const deleted = result.length;
    console.log(`✅ ${deleted} faturamentos removidos.`);
    return { deleted };
  }

  async getBillingsWithFilters(filters: {
    sellerId?: string;
    startDate?: Date;
    endDate?: Date;
    customerDocument?: string;
    invoiceNumber?: string;
    cfop?: string;
    invoiceStage?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{ billings: Billing[]; total: number }> {
    const { sellerId, startDate, endDate, customerDocument, invoiceNumber, cfop, invoiceStage, page = 1, pageSize = 50 } = filters;
    
    let conditions: any[] = [];
    
    // FILTRO PRINCIPAL: Apenas pedidos JÁ FATURADOS (com nota fiscal)
    conditions.push(and(
      isNotNull(billings.invoiceNumber),
      ne(billings.invoiceNumber, '')
    ));
    
    if (sellerId) {
      conditions.push(eq(billings.sellerId, sellerId));
    }
    
    if (startDate) {
      conditions.push(gte(billings.invoiceDate, startDate));
    }
    
    if (endDate) {
      conditions.push(lte(billings.invoiceDate, endDate));
    }
    
    if (customerDocument) {
      conditions.push(eq(billings.customerDocument, customerDocument));
    }
    
    if (invoiceNumber) {
      // Busca parcial normalizada: apenas dígitos, tanto no campo quanto no valor buscado
      const digitsOnly = invoiceNumber.replace(/\D/g, '');
      if (digitsOnly) {
        conditions.push(
          or(
            // Buscar em invoice_number normalizado
            sql`regexp_replace(${billings.invoiceNumber}, '[^0-9]', '', 'g') ILIKE ${'%' + digitsOnly + '%'}`,
            // Buscar também em order_number normalizado
            sql`regexp_replace(${billings.orderNumber}, '[^0-9]', '', 'g') ILIKE ${'%' + digitsOnly + '%'}`
          )
        );
      }
    }
    
    if (cfop) {
      // Normalizar input para robustez (uppercase, trim)
      const normalizedInput = cfop.trim().toUpperCase();
      
      // Mapear tipos para múltiplos CFOPs (incluindo formatos com e sem pontos)
      const cfopGroups: Record<string, string[]> = {
        'VENDA': ['5.102', '5.101', '6.102', '6.101', '5102', '5101', '6102', '6101'],
        'TROCA': ['5.949', '6.949', '5949', '6949'],
        'AMOSTRA': ['5.911', '6.911', '5911', '6911'],
        'BONIFICAÇÃO': ['5.910', '6.910', '5.915', '5910', '6910', '5915'],
        'ENTRADA': ['1.102', '1.202', '1102', '1202'],
        'DEVOLUÇÃO': ['2.556', '1.556', '1.201', '2556', '1556', '1201']
      };

      const cfopCodes = cfopGroups[normalizedInput];
      if (cfopCodes) {
        // Filtrar por múltiplos CFOPs (OR condition)
        const cfopConditions = cfopCodes.map(code => eq(billings.cfop, code));
        conditions.push(or(...cfopConditions));
      } else {
        // Filtro direto por CFOP específico - normalizar formato (com/sem pontos)
        const normalizedCfop = normalizedInput.replace(/\./g, ''); // Remove pontos
        
        if (normalizedCfop.length === 4 && /^\d{4}$/.test(normalizedCfop)) {
          // CFOP válido de 4 dígitos - testar com e sem ponto
          const withDot = normalizedCfop.replace(/(\d)(\d{3})/, '$1.$2');
          conditions.push(
            or(
              eq(billings.cfop, normalizedInput), // Formato original
              eq(billings.cfop, normalizedCfop), // Sem pontos
              eq(billings.cfop, withDot) // Com ponto
            )
          );
        } else {
          // Busca flexível para formatos inesperados
          conditions.push(
            or(
              eq(billings.cfop, normalizedInput),
              sql`${billings.cfop} ILIKE ${'%' + normalizedCfop + '%'}`
            )
          );
        }
      }
    }
    
    if (invoiceStage) {
      conditions.push(eq(billings.invoiceStage, invoiceStage));
    }
    
    // Query com filtros
    const baseQuery = db.select().from(billings);
    
    const query = conditions.length > 0 ? 
      baseQuery.where(and(...conditions)) : 
      baseQuery;
    
    // Contar total de registros
    const totalQuery = db.select({ count: sql`count(*)` }).from(billings);
    const totalWithConditions = conditions.length > 0 ? 
      totalQuery.where(and(...conditions)) : 
      totalQuery;
    
    const [countResult] = await totalWithConditions;
    const total = parseInt(countResult.count?.toString() || '0');
    
    // Aplicar paginação e ordenação
    const offset = (page - 1) * pageSize;
    const paginatedQuery = query
      .orderBy(desc(billings.invoiceDate))
      .limit(pageSize)
      .offset(offset);
    
    const result = await paginatedQuery;
    
    return {
      billings: result,
      total
    };
  }

  async getUniqueSellers(): Promise<Array<{seller_id: string; seller_name: string}>> {
    const result = await db
      .select({
        seller_id: billings.sellerId,
        seller_name: billings.sellerName
      })
      .from(billings)
      .where(and(
        isNotNull(billings.sellerId),
        isNotNull(billings.sellerName),
        ne(billings.sellerId, ''),
        ne(billings.sellerName, '')
      ))
      .groupBy(billings.sellerId, billings.sellerName)
      .orderBy(billings.sellerName);
    
    return result.map(row => ({
      seller_id: row.seller_id || '',
      seller_name: row.seller_name || ''
    }));
  }

  async getBillingsStats(filters: {
    sellerId?: string;
    startDate?: Date;
    endDate?: Date;
    customerDocument?: string;
    invoiceNumber?: string;
    cfop?: string;
    invoiceStage?: string;
  }): Promise<{
    totalInvoices: number;
    totalValue: number;
    averageValue: number;
    paymentMethods: Record<string, { count: number; total: number }>;
  }> {
    // Construir condições WHERE baseado nos filtros
    const conditions: any[] = [];

    if (filters.sellerId) {
      conditions.push(eq(billings.sellerId, filters.sellerId));
    }

    if (filters.startDate) {
      conditions.push(gte(billings.invoiceDate, filters.startDate));
    }

    if (filters.endDate) {
      conditions.push(lte(billings.invoiceDate, filters.endDate));
    }

    if (filters.customerDocument) {
      conditions.push(like(billings.customerDocument, `%${filters.customerDocument}%`));
    }

    if (filters.invoiceNumber) {
      conditions.push(like(billings.invoiceNumber, `%${filters.invoiceNumber}%`));
    }

    if (filters.cfop) {
      // Mapear nome amigável para valores reais de CFOP
      const cfopValues: Record<string, string[]> = {
        'VENDA': ['5.101', '5.102', '6.101', '6.102', '5101', '5102', '6101', '6102'],
        'TROCA': ['5.949', '6.949', '5949', '6949'],
        'AMOSTRA': ['5.911', '6.911', '5911', '6911'],
        'BONIFICAÇÃO': ['5.910', '6.910', '5.915', '5910', '6910', '5915'],
        'ENTRADA': ['1.102', '1.202', '1102', '1202'],
        'DEVOLUÇÃO': ['1.151', '1.201', '1.556', '2.556', '1151', '1201', '1556', '2556']
      };

      if (cfopValues[filters.cfop]) {
        const cfopConditions = cfopValues[filters.cfop].map(cfopValue => 
          eq(billings.cfop, cfopValue)
        );
        conditions.push(or(...cfopConditions));
      }
    }

    if (filters.invoiceStage) {
      conditions.push(eq(billings.invoiceStage, filters.invoiceStage));
    }

    // Query para estatísticas básicas usando SQL aggregates
    const baseQuery = db.select({
      totalInvoices: sql<number>`COUNT(*)`,
      totalValue: sql<number>`COALESCE(SUM(CAST(${billings.totalValue} AS NUMERIC)), 0)`,
      averageValue: sql<number>`COALESCE(AVG(CAST(${billings.totalValue} AS NUMERIC)), 0)`
    }).from(billings);

    const statsWithConditions = conditions.length > 0 ? 
      baseQuery.where(and(...conditions)) : 
      baseQuery;

    const [statsResult] = await statsWithConditions;

    // Query separada para métodos de pagamento (GROUP BY)
    const paymentQuery = db.select({
      paymentMethod: billings.paymentMethod,
      count: sql<number>`COUNT(*)`,
      total: sql<number>`COALESCE(SUM(CAST(${billings.totalValue} AS NUMERIC)), 0)`
    }).from(billings);

    const paymentWithConditions = conditions.length > 0 ? 
      paymentQuery.where(and(...conditions)) : 
      paymentQuery;

    const paymentResults = await paymentWithConditions
      .groupBy(billings.paymentMethod);

    // Processar resultados dos métodos de pagamento
    const paymentMethods: Record<string, { count: number; total: number }> = {};
    
    for (const result of paymentResults) {
      const method = result.paymentMethod || 'Não informado';
      paymentMethods[method] = {
        count: parseInt(result.count.toString()),
        total: parseFloat(result.total.toString())
      };
    }

    return {
      totalInvoices: parseInt(statsResult.totalInvoices.toString()),
      totalValue: parseFloat(statsResult.totalValue.toString()),
      averageValue: parseFloat(statsResult.averageValue.toString()),
      paymentMethods
    };
  }

  async upsertBilling(billing: Partial<InsertBilling> & { omieInvoiceId?: string }): Promise<Billing> {
    // Verificar se já existe
    const existing = await this.getBillingByOmieId(billing.omieInvoiceId);
    
    if (existing) {
      // Atualizar existente
      return this.updateBilling(existing.id, billing);
    } else {
      // Criar novo
      return this.createBilling(billing as InsertBilling);
    }
  }

  async saveBillingIfValid(billing: Partial<InsertBilling> & { omieInvoiceId?: string }): Promise<{
    success: boolean;
    billing?: Billing;
    reason?: string;
    action?: 'created' | 'updated' | 'skipped';
  }> {
    try {
      const invoiceStatus = billing.invoiceStatus?.toString().trim();
      
      // Status códigos SEFAZ: 100=autorizada, 150=autorizada fora prazo, 101=cancelada, 135=evento cancelamento, 155=cancelada extemporânea
      const validStatuses = ['100', '150', '101', '135', '155']; // Apenas códigos essenciais: autorizadas e canceladas
      const isValidStatus = invoiceStatus && validStatuses.includes(invoiceStatus);
      const isCanceled = invoiceStatus && ['101', '135', '155'].includes(invoiceStatus); // Status de cancelamento
      
      if (!invoiceStatus || !isValidStatus) {
        if (!invoiceStatus || (!invoiceStatus.match(/^\d+$/) || invoiceStatus.length > 3)) {
          const reason = `Status inválido: ${invoiceStatus || 'NULL'}`;
          return {
            success: false,
            reason,
            action: 'skipped'
          };
        } else {
          // Status numérico desconhecido - assumir como possível cancelamento e permitir
          console.log(`⚠️ Status desconhecido ${invoiceStatus} para NF ${billing.invoiceNumber} - processando como possível cancelada`);
        }
      }
      
      // NOVA LÓGICA: Dar etapa "CANCELADO" APENAS para notas realmente canceladas
      if (isCanceled) {
        billing.invoiceStage = 'CANCELADO';
      }
      
      // Validação 2: Data da nota fiscal deve ser válida
      if (!billing.invoiceDate) {
        const reason = 'Data da nota fiscal não informada';
        return {
          success: false,
          reason,
          action: 'skipped'
        };
      }
      
      const invoiceDate = new Date(billing.invoiceDate);
      
      // Validação básica de data válida (sem restrição de período)
      if (isNaN(invoiceDate.getTime())) {
        const reason = `Data inválida: ${billing.invoiceDate}`;
        return {
          success: false,
          reason,
          action: 'skipped'
        };
      }
      
      if (invoiceDate.getFullYear() < 2000) {
        const reason = `Data inválida (muito antiga): ${invoiceDate.toLocaleDateString()}`;
        return {
          success: false,
          reason,
          action: 'skipped'
        };
      }
      
      // Validação: Rejeitar valor total zero ou inválido (exceto para notas canceladas)
      const totalValue = typeof billing.totalValue === 'string' 
        ? parseFloat(billing.totalValue.replace(',', '.')) 
        : Number(billing.totalValue);
      
      if ((isNaN(totalValue) || totalValue <= 0) && !isCanceled) {
        const reason = `Valor total inválido: ${billing.totalValue}`;
        return {
          success: false,
          reason,
          action: 'skipped'
        };
      }
      
      // Buscar registro existente por invoice number, omieInvoiceId, ou omieOrderId
      let existing: Billing | undefined;
      
      if (billing.invoiceNumber && billing.invoiceNumber.trim() !== '') {
        existing = await this.getBillingByInvoiceNumber(billing.invoiceNumber);
      }
      
      if (!existing && billing.omieInvoiceId) {
        existing = await this.getBillingByOmieId(billing.omieInvoiceId);
      }
      
      if (!existing && (billing as any).omieOrderId) {
        existing = await this.getBillingByOrderId((billing as any).omieOrderId);
      }
      
      let savedBilling: Billing;
      let action: 'created' | 'updated';
      
      if (existing) {
        // Preservar etapa existente se a nova etapa estiver vazia
        if (!billing.invoiceStage && existing.invoiceStage) {
          billing.invoiceStage = existing.invoiceStage;
        }
        // Preservar invoiceNumber existente se o sync não trouxer NF
        if (!billing.invoiceNumber && existing.invoiceNumber) {
          billing.invoiceNumber = existing.invoiceNumber;
        }
        // Preservar omieInvoiceId existente se o sync não trouxer
        if (!(billing as any).omieInvoiceId && (existing as any).omieInvoiceId) {
          (billing as any).omieInvoiceId = (existing as any).omieInvoiceId;
        }
        // Preservar sellerName existente se o sync não trouxer vendedor
        if (!billing.sellerName && existing.sellerName) {
          (billing as any).sellerName = existing.sellerName;
        }
        // Preservar sellerId existente se o sync não trouxer vendedor
        if (!(billing as any).sellerId && (existing as any).sellerId) {
          (billing as any).sellerId = (existing as any).sellerId;
        }
        // Preservar omieInstanceId existente — NUNCA sobrescrever com instância diferente
        // Isso evita que IND/BSB/SERV corrompam registros que pertencem a outra instância
        if (existing.omieInstanceId) {
          if (billing.omieInstanceId && billing.omieInstanceId !== existing.omieInstanceId) {
            // O mesmo pedido (mesmo omieOrderId/invoiceNumber) está sendo trazido por instância diferente
            // Isso indica credenciais sobrepostas ou pedido pertence à instância original
            console.warn(`⚠️ [INSTANCE-CONFLICT] Pedido ${(billing as any).omieOrderId || billing.invoiceNumber} já pertence à instância ${existing.omieInstanceId}, ignorando atualização da instância ${billing.omieInstanceId}`);
          }
          // Sempre preservar a instância original do registro
          billing.omieInstanceId = existing.omieInstanceId;
        } else if (!billing.omieInstanceId) {
          // Ambos vazios — manter como está
        }
        savedBilling = await this.updateBilling(existing.id, billing);
        action = 'updated';
      } else {
        savedBilling = await this.createBilling(billing as InsertBilling);
        action = 'created';
      }
      
      return {
        success: true,
        billing: savedBilling,
        action
      };
      
    } catch (error) {
      const reason = `Erro interno: ${error instanceof Error ? error.message : 'Erro desconhecido'}`;
      console.error(`❌ ERRO ao processar ${billing.invoiceNumber || billing.omieInvoiceId}:`, error);
      return {
        success: false,
        reason,
        action: 'skipped'
      };
    }
  }

  async markBillingsCancelledByOrderIds(omieOrderIds: string[]): Promise<number> {
    if (!omieOrderIds || omieOrderIds.length === 0) return 0;
    try {
      const result = await db.execute(sql`
        UPDATE billings
        SET is_cancelled = true, invoice_stage = 'CANCELADO'
        WHERE omie_order_id = ANY(${omieOrderIds}::text[])
          AND is_cancelled = false
      `);
      const rowsAffected = (result as any).rowCount || 0;
      if (rowsAffected > 0) {
        console.log(`✅ [CANCEL-SYNC] ${rowsAffected} faturamento(s) marcado(s) como cancelado(s)`);
      }
      return rowsAffected;
    } catch (error) {
      console.error('❌ [CANCEL-SYNC] Erro ao marcar cancelamentos:', error);
      return 0;
    }
  }

  // Métodos de entregas faltantes
  async getActiveDeliveryDrivers(): Promise<any[]> {
    const result = await db.execute(sql`
      SELECT 
        id,
        name,
        phone,
        vehicle_type as "vehicleType",
        license_plate as "licensePlate",
        is_active as "isActive",
        current_location as "currentLocation",
        home_latitude as "homeLatitude",
        home_longitude as "homeLongitude",
        created_at as "createdAt",
        updated_at as "updatedAt"
      FROM delivery_drivers
      WHERE is_active = true
      ORDER BY name
    `);
    return result.rows || [];
  }

  async updateDeliveryDriver(id: string, data: any): Promise<any> {
    const updateData: any = {};
    
    if (data.name !== undefined) updateData.name = data.name;
    if (data.phone !== undefined) updateData.phone = data.phone;
    if (data.email !== undefined) updateData.email = data.email;
    if (data.vehicleType !== undefined) updateData.vehicleType = data.vehicleType;
    if (data.licensePlate !== undefined) updateData.licensePlate = data.licensePlate;
    if (data.isActive !== undefined) updateData.isActive = data.isActive;
    if (data.currentLocation !== undefined) updateData.currentLocation = data.currentLocation;
    // Base de saída do entregador (usada ao criar rota nova no ajuste do dia)
    if (data.homeLatitude !== undefined) updateData.homeLatitude = data.homeLatitude === '' ? null : data.homeLatitude;
    if (data.homeLongitude !== undefined) updateData.homeLongitude = data.homeLongitude === '' ? null : data.homeLongitude;
    
    updateData.updatedAt = agora();
    
    const [result] = await db
      .update(deliveryDrivers)
      .set(updateData)
      .where(eq(deliveryDrivers.id, id))
      .returning();
    
    return result;
  }

  async getDeliveryDriverById(id: string): Promise<any | undefined> {
    const result = await db.execute(sql`
      SELECT 
        id,
        name,
        phone,
        email,
        vehicle_type as "vehicleType",
        license_plate as "licensePlate",
        is_active as "isActive",
        current_location as "currentLocation",
        home_latitude as "homeLatitude",
        home_longitude as "homeLongitude",
        created_at as "createdAt",
        updated_at as "updatedAt"
      FROM delivery_drivers
      WHERE id = ${id}
      LIMIT 1
    `);
    
    return result.rows && result.rows.length > 0 ? result.rows[0] : undefined;
  }

  async getDeliveryDriverByEmail(email: string): Promise<any | undefined> {
    const normalizedEmail = email.toLowerCase().trim();
    console.log(`🔍 [STORAGE] Buscando motorista por email: "${email}" -> normalizado: "${normalizedEmail}"`);
    
    const result = await db.execute(sql`
      SELECT 
        id,
        name,
        phone,
        email,
        vehicle_type as "vehicleType",
        license_plate as "licensePlate",
        is_active as "isActive",
        current_location as "currentLocation",
        home_latitude as "homeLatitude",
        home_longitude as "homeLongitude",
        created_at as "createdAt",
        updated_at as "updatedAt"
      FROM delivery_drivers
      WHERE LOWER(email) = ${normalizedEmail}
      LIMIT 1
    `);
    
    console.log(`🔍 [STORAGE] Resultado da busca: ${result.rows?.length || 0} motoristas encontrados`);
    if (result.rows && result.rows.length > 0) {
      console.log(`✅ [STORAGE] Motorista encontrado: id=${result.rows[0].id}, email=${result.rows[0].email}`);
    }
    
    return result.rows && result.rows.length > 0 ? result.rows[0] : undefined;
  }

  async getDeliveryStats(period: string): Promise<any> {
    let dateCondition = "true";
    
    switch (period) {
      case "today":
        dateCondition = "DATE(scheduled_date) = (now() AT TIME ZONE 'America/Sao_Paulo')::date";
        break;
      case "week":
        dateCondition = "scheduled_date >= DATE_TRUNC('week', (now() AT TIME ZONE 'America/Sao_Paulo')::date)";
        break;
      case "month":
        dateCondition = "scheduled_date >= DATE_TRUNC('month', (now() AT TIME ZONE 'America/Sao_Paulo')::date)";
        break;
    }

    const result = await db.execute(sql`
      SELECT 
        COUNT(*) as total,
        COUNT(CASE WHEN delivery_status = 'pending' THEN 1 END) as pending,
        COUNT(CASE WHEN delivery_status = 'in_transit' THEN 1 END) as in_transit,
        COUNT(CASE WHEN delivery_status = 'delivered' THEN 1 END) as delivered,
        COUNT(CASE WHEN delivery_status = 'failed' THEN 1 END) as failed,
        COUNT(CASE WHEN delivery_status = 'returned' THEN 1 END) as returned
      FROM sales_cards 
      WHERE status = 'completed' AND ${sql.raw(dateCondition)}
    `);
    return result.rows[0] || { total: 0, pending: 0, in_transit: 0, delivered: 0, failed: 0, returned: 0 };
  }

  async getDeliveryMetrics(period: string): Promise<any> {
    let dateCondition = "true";
    
    switch (period) {
      case "today":
        dateCondition = "DATE(scheduled_date) = (now() AT TIME ZONE 'America/Sao_Paulo')::date";
        break;
      case "week":
        dateCondition = "scheduled_date >= DATE_TRUNC('week', (now() AT TIME ZONE 'America/Sao_Paulo')::date)";
        break;
      case "month":
        dateCondition = "scheduled_date >= DATE_TRUNC('month', (now() AT TIME ZONE 'America/Sao_Paulo')::date)";
        break;
    }

    const result = await db.execute(sql`
      SELECT 
        COUNT(*) as todayDeliveries,
        CASE 
          WHEN COUNT(*) > 0 THEN 
            ROUND(COUNT(CASE WHEN delivery_status = 'delivered' THEN 1 END)::numeric / COUNT(*)::numeric, 3)
          ELSE 0 
        END as successRate,
        '2h 30min' as averageDeliveryTime,
        (SELECT COUNT(*) FROM delivery_drivers WHERE is_active = true) as activeDrivers
      FROM sales_cards 
      WHERE status = 'completed' AND ${sql.raw(dateCondition)}
    `);
    
    const metrics = result.rows[0] || { todayDeliveries: 0, successRate: 0, averageDeliveryTime: 'N/A', activeDrivers: 0 };
    return {
      todayDeliveries: parseInt(metrics.todayDeliveries?.toString() || '0') || 0,
      successRate: parseFloat(metrics.successRate?.toString() || '0') || 0,
      averageDeliveryTime: metrics.averageDeliveryTime?.toString() || 'N/A',
      activeDrivers: parseInt(metrics.activeDrivers?.toString() || '0') || 0
    };
  }

  async getAllDeliveries(): Promise<any[]> {
    const result = await db.execute(sql`
      SELECT 
        sc.*,
        COALESCE(c.fantasy_name, c.company_name) as customerName,
        c.address as customerAddress,
        c.phone as customerPhone,
        d.name as driverName
      FROM sales_cards sc
      JOIN customers c ON sc.customer_id = c.id
      LEFT JOIN delivery_drivers d ON sc.delivery_driver_id = d.id
      WHERE sc.status = 'completed'
      ORDER BY sc.scheduled_date DESC
    `);
    return result.rows || [];
  }

  async getDeliveryReport(period: string, startDate?: string, endDate?: string): Promise<any> {
    let dateCondition = "true";
    
    if (period === "custom" && startDate && endDate) {
      dateCondition = `scheduled_date BETWEEN '${startDate}' AND '${endDate}'`;
    } else {
      switch (period) {
        case "today":
          dateCondition = "DATE(scheduled_date) = (now() AT TIME ZONE 'America/Sao_Paulo')::date";
          break;
        case "week":
          dateCondition = "scheduled_date >= DATE_TRUNC('week', (now() AT TIME ZONE 'America/Sao_Paulo')::date)";
          break;
        case "month":
          dateCondition = "scheduled_date >= DATE_TRUNC('month', (now() AT TIME ZONE 'America/Sao_Paulo')::date)";
          break;
      }
    }

    const statsResult = await db.execute(sql`
      SELECT 
        COUNT(*) as totalDeliveries,
        COUNT(CASE WHEN delivery_status = 'delivered' THEN 1 END) as delivered,
        COUNT(CASE WHEN delivery_status = 'failed' THEN 1 END) as failed,
        COUNT(CASE WHEN delivery_status = 'pending' THEN 1 END) as pending,
        COUNT(CASE WHEN delivery_status = 'in_transit' THEN 1 END) as in_transit,
        COUNT(CASE WHEN delivery_status = 'returned' THEN 1 END) as returned,
        CASE 
          WHEN COUNT(*) > 0 THEN 
            COUNT(CASE WHEN delivery_status = 'delivered' THEN 1 END)::numeric / COUNT(*)::numeric
          ELSE 0 
        END as successRate
      FROM sales_cards 
      WHERE status = 'completed' AND ${sql.raw(dateCondition)}
    `);

    const topDriversResult = await db.execute(sql`
      SELECT 
        d.id as driverId,
        d.name as driverName,
        COUNT(*) as deliveries,
        CASE 
          WHEN COUNT(*) > 0 THEN 
            COUNT(CASE WHEN sc.delivery_status = 'delivered' THEN 1 END)::numeric / COUNT(*)::numeric
          ELSE 0 
        END as successRate
      FROM sales_cards sc
      JOIN delivery_drivers d ON sc.delivery_driver_id = d.id
      WHERE sc.status = 'completed' AND ${sql.raw(dateCondition)}
      GROUP BY d.id, d.name
      ORDER BY deliveries DESC, successRate DESC
      LIMIT 5
    `);

    const dailyStatsResult = await db.execute(sql`
      SELECT 
        DATE(scheduled_date) as date,
        COUNT(*) as deliveries,
        COUNT(CASE WHEN delivery_status = 'delivered' THEN 1 END) as success,
        COUNT(CASE WHEN delivery_status = 'failed' THEN 1 END) as failed
      FROM sales_cards 
      WHERE status = 'completed' AND ${sql.raw(dateCondition)}
      GROUP BY DATE(scheduled_date)
      ORDER BY date DESC
      LIMIT 30
    `);

    const stats = statsResult.rows[0] || {};
    return {
      period,
      totalDeliveries: parseInt(stats.totalDeliveries?.toString() || '0') || 0,
      delivered: parseInt(stats.delivered?.toString() || '0') || 0,
      failed: parseInt(stats.failed?.toString() || '0') || 0,
      pending: parseInt(stats.pending?.toString() || '0') || 0,
      in_transit: parseInt(stats.in_transit?.toString() || '0') || 0,
      returned: parseInt(stats.returned?.toString() || '0') || 0,
      successRate: parseFloat(stats.successRate?.toString() || '0') || 0,
      averageDeliveryTime: "2h 30min",
      topDrivers: topDriversResult.rows || [],
      dailyStats: dailyStatsResult.rows || []
    };
  }

  async getDeliveryReportComparison(period: string): Promise<any> {
    return {
      totalDeliveries: 0,
      successRate: 0,
      failed: 0
    };
  }

  async getDeliveryReportDetailed(startDate: string, endDate: string, driverFilter?: string, statusFilter?: string): Promise<any[]> {
    const conditions = [
      sql`dr.route_date >= ${startDate}`,
      sql`dr.route_date <= ${endDate}`,
    ];
    if (driverFilter && driverFilter !== "all") {
      conditions.push(sql`(dr.driver_name = ${driverFilter} OR dr.driver_email = ${driverFilter})`);
    }
    if (statusFilter && statusFilter !== "all") {
      conditions.push(sql`drs.status = ${statusFilter}`);
    }
    const whereClause = sql.join(conditions, sql` AND `);

    const result = await db.execute(sql`
      SELECT 
        drs.order_number,
        drs.customer_name,
        COALESCE(NULLIF(dr.driver_name, ''), INITCAP(SPLIT_PART(dr.driver_email, '@', 1)), 'Não atribuído') as driver_name,
        dr.driver_email,
        dr.route_date,
        drs.status,
        drs.check_in_time AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo' as check_in_time,
        drs.check_out_time AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo' as check_out_time,
        drs.completed_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo' as completed_at,
        drs.notes,
        dr.route_name,
        drs.stop_order,
        b.invoice_number,
        b.invoice_stage
      FROM delivery_route_stops drs
      JOIN delivery_routes dr ON dr.id = drs.route_id
      LEFT JOIN billings b ON b.id = drs.billing_id
      WHERE ${whereClause}
      ORDER BY dr.route_date DESC, dr.driver_name, drs.stop_order
    `);

    return result.rows.map((row: any) => ({
      orderNumber: row.order_number || row.invoice_number || '-',
      customerName: row.customer_name,
      driverName: row.driver_name,
      routeDate: row.route_date,
      status: row.status,
      checkInTime: row.check_in_time,
      checkOutTime: row.check_out_time,
      completedAt: row.completed_at,
      notes: row.notes,
      routeName: row.route_name,
      invoiceStage: row.invoice_stage,
      delivered: ['efetuada', 'entregue'].includes(row.status),
    }));
  }

  async getDeliveryDriverStats(): Promise<any> {
    const result = await db.execute(sql`
      SELECT 
        COUNT(*) as total,
        COUNT(CASE WHEN is_active = true THEN 1 END) as active,
        COUNT(CASE WHEN is_active = false THEN 1 END) as inactive
      FROM delivery_drivers
    `);
    return result.rows[0] || { total: 0, active: 0, inactive: 0 };
  }

  // Delivery routes operations
  async getDeliveryRoutes(filters?: { status?: string; routeDate?: string | Date; dateFrom?: string; dateTo?: string; driverId?: string; savedOnly?: boolean }): Promise<any[]> {
    let query = db.select().from(deliveryRoutes);
    
    const conditions: any[] = [];
    if (filters?.status) {
      conditions.push(eq(deliveryRoutes.status, filters.status));
    }
    if (filters?.driverId) {
      conditions.push(eq(deliveryRoutes.driverId, filters.driverId));
    }
    if (filters?.routeDate) {
      // Usar comparação de string YYYY-MM-DD para evitar problemas de timezone
      const dateStr = typeof filters.routeDate === 'string' 
        ? filters.routeDate.split('T')[0]
        : filters.routeDate.toISOString().split('T')[0];
      conditions.push(sql`${deliveryRoutes.routeDate}::text LIKE ${dateStr + '%'}`);
    }
    // Periodo de/ate (YYYY-MM-DD), comparando so a parte da data
    if (filters?.dateFrom) {
      conditions.push(sql`substr(${deliveryRoutes.routeDate}::text, 1, 10) >= ${String(filters.dateFrom).slice(0, 10)}`);
    }
    if (filters?.dateTo) {
      conditions.push(sql`substr(${deliveryRoutes.routeDate}::text, 1, 10) <= ${String(filters.dateTo).slice(0, 10)}`);
    }
    if (filters?.savedOnly) {
      // Filtrar apenas rotas salvas (que têm routeName)
      conditions.push(isNotNull(deliveryRoutes.routeName));
    }
    
    if (conditions.length > 0) {
      query = query.where(and(...conditions)) as any;
    }
    
    const routes = await query.orderBy(desc(deliveryRoutes.routeDate));
    
    // Buscar as paradas de cada rota
    const routesWithStops = await Promise.all(
      routes.map(async (route) => {
        const stops = await db
          .select()
          .from(deliveryRouteStops)
          .where(eq(deliveryRouteStops.routeId, route.id))
          .orderBy(deliveryRouteStops.stopOrder);

        // Numero da NF de cada parada (billing_id -> billing_pipeline.invoice_number)
        const bIds = stops.map((s: any) => s.billingId).filter((x: any) => !!x) as string[];
        let nfMap = new Map<string, string | null>();
        if (bIds.length) {
          try {
            const bps = await db
              .select({ id: billingPipeline.id, invoiceNumber: billingPipeline.invoiceNumber })
              .from(billingPipeline)
              .where(inArray(billingPipeline.id, bIds));
            nfMap = new Map(bps.map((b: any) => [b.id, b.invoiceNumber || null]));
          } catch (e: any) {
            console.warn('[getDeliveryRoutes] NF das paradas:', e?.message);
          }
        }

        return {
          ...route,
          stops: stops.map((s: any) => ({ ...s, invoiceNumber: s.billingId ? (nfMap.get(s.billingId) ?? null) : null })),
        };
      })
    );
    
    return routesWithStops;
  }

  async getDeliveryRoute(id: string): Promise<any | undefined> {
    const [route] = await db.select().from(deliveryRoutes).where(eq(deliveryRoutes.id, id));
    return route;
  }

  async createDeliveryRoute(route: any): Promise<any> {
    const [newRoute] = await db.insert(deliveryRoutes).values(route).returning();
    return newRoute;
  }

  async updateDeliveryRoute(id: string, route: any): Promise<any> {
    const [updated] = await db
      .update(deliveryRoutes)
      .set({ ...route, updatedAt: agora() })
      .where(eq(deliveryRoutes.id, id))
      .returning();
    return updated;
  }

  async deleteDeliveryRoute(id: string): Promise<void> {
    await db.delete(deliveryRoutes).where(eq(deliveryRoutes.id, id));
  }

  async createDeliveryRouteStop(stop: any): Promise<any> {
    const [newStop] = await db.insert(deliveryRouteStops).values(stop).returning();
    return newStop;
  }

  async getDeliveryRouteStops(routeId: string): Promise<any[]> {
    return await db
      .select()
      .from(deliveryRouteStops)
      .where(eq(deliveryRouteStops.routeId, routeId))
      .orderBy(deliveryRouteStops.stopOrder);
  }

  async updateDeliveryRouteStop(id: string, stop: any): Promise<any> {
    const [updated] = await db
      .update(deliveryRouteStops)
      .set({ ...stop, updatedAt: agora() })
      .where(eq(deliveryRouteStops.id, id))
      .returning();
    return updated;
  }

  async reorderStop(stopId: string, routeId: string, newPosition: number): Promise<any> {
    return await db.transaction(async (tx) => {
      // Buscar a parada atual
      const [currentStop] = await tx.select().from(deliveryRouteStops).where(eq(deliveryRouteStops.id, stopId));
      if (!currentStop) throw new Error('Parada não encontrada');

      const oldPosition = currentStop.stopOrder;

      // Se está subindo na fila (nova posição < antiga)
      if (newPosition < oldPosition) {
        await tx.update(deliveryRouteStops)
          .set({ stopOrder: sql`${deliveryRouteStops.stopOrder} + 1`, updatedAt: agora() })
          .where(
            and(
              eq(deliveryRouteStops.routeId, routeId),
              sql`${deliveryRouteStops.stopOrder} >= ${newPosition} AND ${deliveryRouteStops.stopOrder} < ${oldPosition}`
            )
          );
      }
      // Se está descendo na fila (nova posição > antiga)
      else if (newPosition > oldPosition) {
        await tx.update(deliveryRouteStops)
          .set({ stopOrder: sql`${deliveryRouteStops.stopOrder} - 1`, updatedAt: agora() })
          .where(
            and(
              eq(deliveryRouteStops.routeId, routeId),
              sql`${deliveryRouteStops.stopOrder} > ${oldPosition} AND ${deliveryRouteStops.stopOrder} <= ${newPosition}`
            )
          );
      }

      // Atualizar a posição da parada
      const [updated] = await tx.update(deliveryRouteStops)
        .set({ stopOrder: newPosition, updatedAt: agora() })
        .where(eq(deliveryRouteStops.id, stopId))
        .returning();

      return updated;
    });
  }

  async countRoutesForDriverOnDate(driverId: string, date: Date): Promise<number> {
    const result = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(deliveryRoutes)
      .where(
        and(
          eq(deliveryRoutes.driverId, driverId),
          eq(deliveryRoutes.routeDate, sql`${date}::date`)
        )
      );
    return result[0]?.count || 0;
  }

  async saveRouteWithStops(route: any, stops: any[]): Promise<{ route: any; stops: any[] }> {
    console.log(`💾 [STORAGE] saveRouteWithStops - Iniciando transação`);
    console.log(`💾 [STORAGE] Route data:`, JSON.stringify(route, null, 2));
    console.log(`💾 [STORAGE] Stops count: ${stops.length}`);
    
    // Usar transação para garantir atomicidade
    return await db.transaction(async (tx) => {
      console.log(`💾 [STORAGE] Inserindo rota no banco...`);
      // Salvar a rota
      const [savedRoute] = await tx.insert(deliveryRoutes).values(route).returning();
      console.log(`✅ [STORAGE] Rota salva com ID: ${savedRoute.id}, routeDate: ${savedRoute.routeDate}`);
      
      // Salvar as paradas com routeId (se houver)
      const stopsWithRouteId = stops.map(stop => ({
        ...stop,
        routeId: savedRoute.id
      }));
      
      console.log(`💾 [STORAGE] Inserindo ${stopsWithRouteId.length} paradas...`);
      const savedStops = stopsWithRouteId.length > 0 
        ? await tx.insert(deliveryRouteStops).values(stopsWithRouteId).returning()
        : [];
      console.log(`✅ [STORAGE] ${savedStops.length} paradas salvas`);
      
      return { route: savedRoute, stops: savedStops };
    });
  }

  async updateBillingsStatus(billingIds: string[], newStage: string): Promise<void> {
    if (billingIds.length === 0) return;
    
    await db
      .update(billings)
      .set({ invoiceStage: newStage, updatedAt: agora() })
      .where(inArray(billings.id, billingIds));
    
    console.log(`✅ Atualizados ${billingIds.length} billings para status: ${newStage}`);
  }

  // Debito vencido por documento — fonte unica: receivables (server/divida-viva.ts)
  async getOverdueDebtByDocument(document: string): Promise<any | undefined> {
    // Normaliza REMOVENDO TODOS os não-dígitos (antes só tirava .-/, o que deixava
    // passar espaços e outros caracteres → falso-negativo que soltava devedores no
    // bloqueio E na liberação automática). Exige >= 11 dígitos (CPF/CNPJ válido).
    const normalizedSearchDocument = String(document || '').replace(/\D/g, '');
    if (normalizedSearchDocument.length < 11) {
      console.log(`ℹ️ [STORAGE] Documento sem dígitos suficientes para busca de débito: "${document}"`);
      return undefined;
    }
    // FASE 3.4r - Fonte de verdade dos débitos vencidos passou a ser a aba Contas a
    // Receber (tabela `receivables`), NAO mais a tabela `overdueDebts` (sync do Omie,
    // defasada) — que estava soltando no bloqueio E na liberação automática clientes
    // que de fato tinham débito vencido.
    // E4 (06/set/2026): a condição de "débito vivo" (em aberto, vencido por
    // dia-calendário BRT, sem fantasma, sem devolução/outra praça, sem histórico
    // Omie) é a REGRA ÚNICA de server/divida-viva.ts (whereDebitoVivoSql) —
    // a mesma da tela de Débitos Vencidos, do alerta e dos relatórios.
    const result: any = await db.execute(sql`
      SELECT MAX(r.customer_name) AS client_name,
             SUM(r.amount - COALESCE(r.amount_paid, 0)) AS saldo,
             MAX(((now() AT TIME ZONE 'America/Sao_Paulo')::date - (r.due_date)::date)) AS max_dias,
             COUNT(*)::int AS n
      FROM receivables r
      WHERE ${whereDebitoVivoSql('r')}
        AND regexp_replace(COALESCE(r.customer_document, ''), '[^0-9]', '', 'g') = ${normalizedSearchDocument}`);
    const row: any = (result.rows || [])[0] || {};
    const n = Number(row.n || 0);
    const saldoNum = Number(row.saldo || 0);
    // Piso de tolerância: débitos vencidos totais de até R$ 50,00 NÃO bloqueiam a venda
    // (evita travar pedido por centavos / 1 dia de atraso). Só bloqueia acima do piso.
    const DEBT_BLOCK_TOLERANCE = PISO_DEBITO_BLOQUEIO;
    if (n > 0 && saldoNum > DEBT_BLOCK_TOLERANCE) {
      const totalAmount = saldoNum.toFixed(2);
      const maxDaysOverdue = Number(row.max_dias || 0);
      console.log(`✅ [STORAGE] Débito vencido (Contas a Receber): ${row.client_name} - R$ ${totalAmount} (${n} título(s), ${maxDaysOverdue}d, doc ${normalizedSearchDocument})`);
      return {
        clientName: row.client_name || '',
        clientDocument: normalizedSearchDocument,
        totalAmount,
        maxDaysOverdue,
        titlesCount: n,
        source: 'receivables',
        debts: [],
      };
    }
    if (n > 0) {
      console.log(`ℹ️ [STORAGE] Débito vencido de R$ ${saldoNum.toFixed(2)} dentro da tolerância (<= R$ ${DEBT_BLOCK_TOLERANCE}) — não bloqueia: doc ${normalizedSearchDocument}`);
    } else {
      console.log(`ℹ️ [STORAGE] Nenhum débito vencido (Contas a Receber) para: ${normalizedSearchDocument}`);
    }
    return undefined;
  }

  async getAllBillingsWithOrderId(): Promise<any[]> {
    return await db
      .select()
      .from(billings)
      .where(isNotNull(billings.omieOrderId))
      .orderBy(desc(billings.invoiceDate));
  }

  // Route optimization operations
  async getUserById(id: string): Promise<User | undefined> {
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, id))
      .limit(1);
    return user;
  }

  async getVisitAgenda(filters: {
    sellerId?: string;
    startDate?: string;
    endDate?: string;
    visitStatus?: string;
  }): Promise<any[]> {
    const conditions = [];
    
    if (filters.sellerId) {
      conditions.push(eq(visitAgenda.sellerId, filters.sellerId));
    }
    if (filters.startDate) {
      conditions.push(gte(visitAgenda.scheduledDate, new Date(filters.startDate)));
    }
    if (filters.endDate) {
      conditions.push(lte(visitAgenda.scheduledDate, new Date(filters.endDate)));
    }
    if (filters.visitStatus) {
      conditions.push(eq(visitAgenda.visitStatus, filters.visitStatus));
    }

    return await db
      .select()
      .from(visitAgenda)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(visitAgenda.scheduledDate);
  }

  async createDailyRoute(data: any): Promise<any> {
    const [route] = await db
      .insert(dailyRoutes)
      .values(data)
      .returning();
    return route;
  }

  async getDailyRoute(id: string): Promise<any | undefined> {
    const [route] = await db
      .select()
      .from(dailyRoutes)
      .where(eq(dailyRoutes.id, id))
      .limit(1);
    return route;
  }

  async getDailyRouteBySellerAndDate(sellerId: string, date: Date): Promise<any | undefined> {
    // Input date is in UTC (e.g., 2025-11-12T00:00:00.000Z)
    // Create start/end of that calendar day in UTC using UTC methods
    const startOfDay = new Date(date);
    startOfDay.setUTCHours(0, 0, 0, 0);
    
    const endOfDay = new Date(date);
    endOfDay.setUTCHours(23, 59, 59, 999);

    const [route] = await db
      .select()
      .from(dailyRoutes)
      .where(and(
        eq(dailyRoutes.sellerId, sellerId),
        gte(dailyRoutes.routeDate, startOfDay),
        lte(dailyRoutes.routeDate, endOfDay)
      ))
      .limit(1);
    return route;
  }

  async updateDailyRoute(id: string, data: any): Promise<any> {
    const [route] = await db
      .update(dailyRoutes)
      .set({ ...data, updatedAt: agora() })
      .where(eq(dailyRoutes.id, id))
      .returning();
    return route;
  }

  async deleteDailyRoute(id: string): Promise<void> {
    await db
      .delete(dailyRoutes)
      .where(eq(dailyRoutes.id, id));
  }

  async getLastCheckpoint(dailyRouteId: string): Promise<any | undefined> {
    const [checkpoint] = await db
      .select()
      .from(routeCheckpoints)
      .where(eq(routeCheckpoints.dailyRouteId, dailyRouteId))
      .orderBy(desc(routeCheckpoints.sequenceNumber))
      .limit(1);
    return checkpoint;
  }

  async getRouteCheckpoints(dailyRouteId: string): Promise<any[]> {
    const results = await db
      .select()
      .from(routeCheckpoints)
      .leftJoin(customers, eq(routeCheckpoints.customerId, customers.id))
      .leftJoin(salesCards, eq(routeCheckpoints.visitId, salesCards.id))
      .where(eq(routeCheckpoints.dailyRouteId, dailyRouteId))
      .orderBy(routeCheckpoints.sequenceNumber);
    
    // Retornar com coordenadas do checkpoint (capturadas durante check-in/check-out)
    const mapped: any[] = results.filter(row => row.route_checkpoints !== null && row.route_checkpoints !== undefined).map(row => ({
      ...(row.route_checkpoints || {}),
      latitude: row.route_checkpoints?.checkpointLatitude ? parseFloat(row.route_checkpoints.checkpointLatitude.toString()) : null,
      longitude: row.route_checkpoints?.checkpointLongitude ? parseFloat(row.route_checkpoints.checkpointLongitude.toString()) : null,
      customerName: row.customers?.fantasyName || row.customers?.name || null,
      photoUrl: row.sales_cards?.checkInPhotoUrl || null,
      customerRegisteredLatitude: row.customers?.latitude || null,
      customerRegisteredLongitude: row.customers?.longitude || null
    }));

    // 📷 Check-in de LEAD: não tem sales_card, então a foto vem da própria parada do lead
    // (route_checkpoints.lead_photo, gravada no check-in) ou — para check-ins anteriores a essa
    // coluna — da foto do lead quando o último check-in dele é deste mesmo checkpoint (±20h).
    // A foto NÃO trafega aqui (base64 pesado): devolvemos a URL que serve a imagem sob demanda.
    if (mapped.some((c: any) => c.checkpointType === 'check_in' && String(c.visitId || '').startsWith('lead:'))) {
      try {
        await ensureLeadPhotoColumn();
        const r: any = await db.execute(sql`
          SELECT rc.id,
                 (rc.lead_photo IS NOT NULL) AS has_cp,
                 (l.photo IS NOT NULL AND l.photo <> '' AND l.last_check_in_at IS NOT NULL
                   AND ABS(EXTRACT(EPOCH FROM (l.last_check_in_at - rc.checkpoint_time))) < 72000) AS has_lead
          FROM route_checkpoints rc
          LEFT JOIN leads l ON l.id = rc.customer_id
          WHERE rc.daily_route_id = ${dailyRouteId}
            AND rc.checkpoint_type = 'check_in'
            AND rc.visit_id LIKE 'lead:%'
        `);
        const comFoto = new Set<string>(((r?.rows || []) as any[]).filter((x: any) => x.has_cp || x.has_lead).map((x: any) => String(x.id)));
        for (const c of mapped) {
          if (!c.photoUrl && comFoto.has(String(c.id))) c.photoUrl = `/api/route-checkpoints/${c.id}/foto-lead`;
        }
      } catch (e: any) { console.warn('[CP-LEAD-FOTO] falha ao marcar foto do lead:', e?.message || e); }
    }
    return mapped;
  }

  async createRouteCheckpoint(data: any): Promise<any> {
    const [checkpoint] = await db
      .insert(routeCheckpoints)
      .values(data)
      .returning();
    return checkpoint;
  }

  async getRouteCheckpointById(checkpointId: string): Promise<any | undefined> {
    const [checkpoint] = await db
      .select()
      .from(routeCheckpoints)
      .where(eq(routeCheckpoints.id, checkpointId))
      .limit(1);
    return checkpoint;
  }

  async updateRouteCheckpoint(id: string, data: Partial<{
    validationStatus: string;
    validatedBy: string;
    validatedAt: Date;
  }>): Promise<any> {
    const [checkpoint] = await db
      .update(routeCheckpoints)
      .set(data)
      .where(eq(routeCheckpoints.id, id))
      .returning();
    return checkpoint;
  }

  // Gerar agenda futura de visitas para os próximos meses
  async generateFutureVisitAgenda(monthsAhead: number = 3): Promise<{
    processed: number;
    generated: number;
    errors: number;
    details: any[];
  }> {
    const results = {
      processed: 0,
      generated: 0,
      errors: 0,
      details: [] as any[]
    };

    try {
      // Buscar todos os clientes com periodicidade configurada
      const clientsWithPeriodicity = await db
        .select()
        .from(customers)
        .where(and(
          isNotNull(customers.visitPeriodicity),
          isNotNull(customers.weekdays)
        ));

      console.log(`📋 Encontrados ${clientsWithPeriodicity.length} clientes com periodicidade configurada`);

      const futureDate = dataCalendario(hojeBR());
      futureDate.setMonth(futureDate.getMonth() + monthsAhead);

      for (const customer of clientsWithPeriodicity) {
        results.processed++;

        try {
          // Buscar último card pendente deste cliente
          const [lastCard] = await db
            .select()
            .from(salesCards)
            .where(and(
              eq(salesCards.customerId, customer.id),
              eq(salesCards.status, 'pending')
            ))
            .orderBy(desc(salesCards.scheduledDate))
            .limit(1);

          if (!lastCard) {
            results.details.push({
              customerId: customer.id,
              customerName: customer.name,
              warning: 'Nenhum card pendente encontrado'
            });
            continue;
          }

          // Gerar cards futuros até a data limite
          let cardsGenerated = 0;
          const maxCards = 50; // Limite de segurança

          while (cardsGenerated < maxCards) {
            // Buscar SEMPRE o último card pendente do cliente
            const [latestCard] = await db
              .select()
              .from(salesCards)
              .where(and(
                eq(salesCards.customerId, customer.id),
                eq(salesCards.status, 'pending')
              ))
              .orderBy(desc(salesCards.scheduledDate))
              .limit(1);

            if (!latestCard) {
              console.log(`❌ Cliente ${customer.id} sem card pendente`);
              break;
            }
            
            // Verificar se já atingiu a data futura
            if (new Date(latestCard.scheduledDate) >= futureDate) {
              console.log(`✅ Cliente ${customer.id} já tem cards até ${latestCard.scheduledDate.toISOString().split('T')[0]}`);
              break;
            }

            // Gerar próximo card
            console.log(`🔄 Gerando próximo card para ${customer.id} (último: ${latestCard.scheduledDate.toISOString().split('T')[0]})`);
            const nextCard = await this.generateNextSalesCard(latestCard.id);
            
            if (!nextCard) {
              console.log(`❌ generateNextSalesCard retornou NULL para cliente ${customer.id} (${customer.name}), card ${latestCard.id}`);
              results.details.push({
                customerId: customer.id,
                customerName: customer.name,
                error: 'generateNextSalesCard retornou NULL'
              });
              results.errors++;
              break;
            }
            
            // Verificar se realmente gerou um card novo (não retornou o mesmo)
            if (nextCard.id === latestCard.id) {
              console.log(`⚠️ generateNextSalesCard retornou o mesmo card para ${customer.id}`);
              break;
            }

            console.log(`✅ Card gerado para ${customer.id}: ${nextCard.scheduledDate.toISOString().split('T')[0]}`);
            cardsGenerated++;
            results.generated++;
          }

          results.details.push({
            customerId: customer.id,
            customerName: customer.name,
            periodicity: customer.visitPeriodicity,
            cardsGenerated
          });

        } catch (error: any) {
          results.errors++;
          results.details.push({
            customerId: customer.id,
            customerName: customer.name,
            error: error.message
          });
        }
      }

      console.log(`✅ Geração de agenda futura concluída: ${results.generated} cards criados`);
      return results;

    } catch (error) {
      console.error('❌ Erro ao gerar agenda futura:', error);
      throw error;
    }
  }

  // Recalcular datas de visita para todos os cards baseado no cronograma do cliente
  async recalculateAllVisitDates(): Promise<{
    processed: number;
    updated: number;
    errors: number;
    details: any[];
  }> {
    const results = {
      processed: 0,
      updated: 0,
      errors: 0,
      details: [] as any[]
    };

    try {
      // Buscar todos os cards pendentes
      const allCards = await db
        .select()
        .from(salesCards)
        .where(eq(salesCards.status, 'pending'))
        .orderBy(salesCards.attendanceStartDate);

      console.log(`📋 Encontrados ${allCards.length} cards pendentes para recalcular`);

      for (const card of allCards) {
        results.processed++;

        try {
          // Buscar dados do cliente
          const [customer] = await db
            .select()
            .from(customers)
            .where(eq(customers.id, card.customerId));

          if (!customer) {
            results.errors++;
            results.details.push({
              cardId: card.id,
              error: 'Cliente não encontrado'
            });
            continue;
          }

          let newScheduledDate: Date;
          let calculationMethod: string;

          // Verificar se cliente tem cronograma avançado configurado
          if (customer.weekdays && customer.visitPeriodicity) {
            const { calculateNextVisitDate } = await import('@shared/visitSchedule');
            
            let parsedWeekdays: string[] = [];
            try {
              parsedWeekdays = typeof customer.weekdays === 'string' 
                ? JSON.parse(customer.weekdays) 
                : customer.weekdays;
            } catch (e) {
              parsedWeekdays = [];
            }

            if (parsedWeekdays.length > 0) {
              // Usar attendanceStartDate como referência para primeira visita
              const result = calculateNextVisitDate({
                weekdays: parsedWeekdays as any[],
                periodicity: customer.visitPeriodicity as any,
                referenceDate: card.attendanceStartDate || card.createdAt || undefined
              });
              newScheduledDate = result.nextDate;
              calculationMethod = 'advanced_schedule';
            } else {
              // Fallback para lógica antiga
              newScheduledDate = this.calculateNextRecurrenceDate(
                card.routeDay,
                card.recurrenceType,
                card.attendanceStartDate || card.createdAt || undefined
              );
              calculationMethod = 'legacy_schedule';
            }
          } else {
            // Usar lógica antiga
            newScheduledDate = this.calculateNextRecurrenceDate(
              card.routeDay,
              card.recurrenceType,
              card.attendanceStartDate || card.createdAt || undefined
            );
            calculationMethod = 'legacy_schedule';
          }

          // Derivar routeDay da nova data
          const dayOfWeek = newScheduledDate.getDay();
          const weekdayNames = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sab'];
          const derivedRouteDay = weekdayNames[dayOfWeek];

          // Atualizar card apenas se a data mudou
          if (card.scheduledDate.getTime() !== newScheduledDate.getTime()) {
            await db
              .update(salesCards)
              .set({
                scheduledDate: newScheduledDate,
                routeDay: derivedRouteDay,
                updatedAt: agora()
              })
              .where(eq(salesCards.id, card.id));

            results.updated++;
            results.details.push({
              cardId: card.id,
              customerId: customer.id,
              customerName: customer.name,
              oldDate: card.scheduledDate,
              newDate: newScheduledDate,
              method: calculationMethod
            });
          }

        } catch (error: any) {
          results.errors++;
          results.details.push({
            cardId: card.id,
            error: error.message
          });
        }
      }

      console.log(`✅ Recálculo concluído: ${results.updated} atualizados, ${results.errors} erros`);
      return results;

    } catch (error) {
      console.error('❌ Erro ao recalcular datas de visita:', error);
      throw error;
    }
  }

  // Lead operations
  async getLeads(): Promise<Lead[]> {
    try {
      const result = await db.select().from(leads).orderBy(desc(leads.createdAt));
      console.log('📋 [STORAGE] getLeads: Query retornou', result.length, 'leads');
      return result;
    } catch (error) {
      console.error('❌ [STORAGE] Erro no getLeads:', error);
      throw error;
    }
  }
  
  async getLead(id: string): Promise<Lead | undefined> {
    const [lead] = await db.select().from(leads).where(eq(leads.id, id));
    return lead;
  }
  
  async createLead(leadData: InsertLead): Promise<Lead> {
    const values = {
      ...leadData,
      latitude: leadData.latitude.toString(),
      longitude: leadData.longitude.toString(),
    };
    const [lead] = await db.insert(leads).values(values).returning();
    return lead;
  }
  
  async updateLead(id: string, leadData: Partial<InsertLead>): Promise<Lead> {
    const values = {
      ...leadData,
      ...(leadData.latitude && { latitude: leadData.latitude.toString() }),
      ...(leadData.longitude && { longitude: leadData.longitude.toString() }),
      updatedAt: agora(),
    };
    const [lead] = await db
      .update(leads)
      .set(values)
      .where(eq(leads.id, id))
      .returning();
    return lead;
  }
  
  async deleteLead(id: string): Promise<void> {
    await db.delete(leads).where(eq(leads.id, id));
  }
  
  // Lead Visit operations
  async getLeadVisits(leadId: string): Promise<LeadVisit[]> {
    return await db
      .select()
      .from(leadVisits)
      .where(eq(leadVisits.leadId, leadId))
      .orderBy(desc(leadVisits.visitDate));
  }
  
  async createLeadVisit(visitData: InsertLeadVisit): Promise<LeadVisit> {
    const [visit] = await db.insert(leadVisits).values(visitData).returning();
    
    // If temperature was provided, update the lead's temperature as well
    if (visitData.temperature) {
      await db.update(leads)
        .set({ temperature: visitData.temperature, updatedAt: agora() })
        .where(eq(leads.id, visitData.leadId));
    }
    
    return visit;
  }
  
  // Chat Agents operations
  async getChatAgents(): Promise<ChatAgent[]> {
    // Retornar apenas agentes ativos (cadastrados e ativos no Integra)
    return await db.select().from(chatAgents).where(eq(chatAgents.isActive, true));
  }
  
  async createChatAgent(agentData: InsertChatAgent): Promise<ChatAgent> {
    const [agent] = await db.insert(chatAgents).values(agentData).returning();
    return agent;
  }
  
  async deleteChatAgent(id: string): Promise<void> {
    await db.delete(chatAgents).where(eq(chatAgents.id, id));
  }
  
  async updateChatAgentStatus(id: string, status: string): Promise<ChatAgent> {
    const [agent] = await db
      .update(chatAgents)
      .set({ status, updatedAt: agora() })
      .where(eq(chatAgents.id, id))
      .returning();
    return agent;
  }

  async updateChatAgentPresence(id: string, status: string): Promise<ChatAgent> {
    const [agent] = await db
      .update(chatAgents)
      .set({ status, lastSeenAt: agora(), updatedAt: agora() })
      .where(eq(chatAgents.id, id))
      .returning();
    return agent;
  }

  // Sincronizar usuários ativos como agentes de chat
  // Sincroniza a lista de ATENDENTES do ChatCenter a partir dos usuários do sistema.
  //
  // DEZ/2026 — duas correções, as duas pedidas pelo estrago que a versão anterior fazia:
  //
  // 1. NÃO APAGA MAIS. Antes a primeira linha era `delete(chatAgents)`, "para garantir
  //    carga limpa". O problema é que `chat_conversations.assigned_agent_id` aponta para
  //    essas fichas: apagar todas deixava TODA conversa em andamento apontando para um id
  //    que não existe mais. Agora é aditivo — cria quem falta, atualiza quem mudou, e
  //    desativa (is_active = false) quem saiu, em vez de sumir com a ficha.
  //
  // 2. QUEM É DO TIME. Olhar só `role` deixava de fora quem está como vendedor com
  //    `seller_type = 'telemarketing'` — que é o caso de boa parte do telemarketing e o
  //    que a etiqueta "Telemarketing" da tela de usuários mostra. Mesma regra do
  //    lead-capture e do rodízio da fila: papel OU tipo de vendedor.
  async syncUsersAsAgents(): Promise<void> {
    try {
      const allUsers = await this.getUsers();
      const relevantRoles = ['admin', 'coordinator', 'telemarketing', 'administrative'];
      const doTime = (u: any) => relevantRoles.includes(String(u.role))
        || String((u as any).sellerType ?? (u as any).seller_type ?? '') === 'telemarketing';
      const ativos = allUsers.filter(u => u.isActive && doTime(u));

      const existentes = await db.select().from(chatAgents);
      const porUser = new Map(existentes.filter(a => a.userId).map(a => [String(a.userId), a]));

      let criados = 0, atualizados = 0, desativados = 0;
      for (const user of ativos) {
        // chat_agents.email e NOT NULL UNIQUE: usuario sem e-mail nao vira ficha, em vez
        // de estourar e derrubar a sincronizacao inteira no meio.
        const email = String(user.email || '').trim();
        if (!email) { console.warn(`[SYNC-AGENTS] ${user.id} sem e-mail — fora da lista de atendentes`); continue; }
        const nome = [(user as any).firstName, (user as any).lastName].filter(Boolean).join(' ').trim() || email;
        const atual = porUser.get(String(user.id));
        if (!atual) {
          await db.insert(chatAgents).values({
            userId: user.id, name: nome, email, phone: user.phone,
            status: 'offline', isActive: true,
          }).onConflictDoNothing();
          criados++;
          continue;
        }
        // Atualiza só o que tem valor de verdade no cadastro; nunca apaga o que já está lá.
        const mudanca: any = {};
        if (nome && nome !== atual.name) mudanca.name = nome;
        if (user.phone && user.phone !== atual.phone) mudanca.phone = user.phone;
        if (atual.isActive === false) mudanca.isActive = true;
        if (Object.keys(mudanca).length) {
          await db.update(chatAgents).set(mudanca).where(eq(chatAgents.id, atual.id));
          atualizados++;
        }
      }

      // Saiu do time (inativo no sistema, ou mudou de papel): a ficha é DESATIVADA, não
      // removida — assim as conversas que ela atendeu continuam com dono válido.
      const idsAtivos = new Set(ativos.map(u => String(u.id)));
      for (const a of existentes) {
        if (!a.userId || !a.isActive) continue;
        if (idsAtivos.has(String(a.userId))) continue;
        await db.update(chatAgents).set({ isActive: false }).where(eq(chatAgents.id, a.id));
        desativados++;
      }

      console.log(`✅ [SYNC-AGENTS] ${criados} criado(s), ${atualizados} atualizado(s), ${desativados} desativado(s) — nenhuma ficha apagada`);
    } catch (error) {
      console.error(`❌ [SYNC-AGENTS] Erro ao sincronizar agentes:`, error);
    }
  }

  // Encerrar conversas inativas (timeout configurável, padrão 30 min)
  // Retorna objeto com conversas fechadas para envio de mensagem de finalização
  async closeInactiveConversations(): Promise<{ count: number; conversations: Array<{ id: string; customerPhone: string; customerName: string }> }> {
    try {
      // Tempo de inatividade antes de finalizar automaticamente. Antes era FIXO em 10 min,
      // o que encerrava a conversa de um cliente que só tinha saído para buscar o CPF.
      // Agora vem de system_settings 'chat_auto_close_min' (padrão 120). Valor <= 0
      // desliga o encerramento automático. A finalização manual pelo vendedor
      // (botão "Finalizar") continua sempre permitida, independentemente deste tempo.
      let timeoutMinutes = 120;
      try {
        const cfg: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = 'chat_auto_close_min' LIMIT 1`);
        const raw = String(cfg.rows?.[0]?.value ?? '').replace(/^"|"$/g, '').trim();
        if (raw !== '') {
          const n = parseInt(raw, 10);
          if (!isNaN(n)) timeoutMinutes = n;
        }
      } catch { /* mantém o padrão */ }
      if (!(timeoutMinutes > 0)) return { count: 0, conversations: [] };
      // ⏰ last_message_time guarda o INSTANTE em UTC (Fase 3 do fuso): o corte sai do
      // relogio real, sem deslocamento. Ver shared/tempo.ts.
      const cutoffTime = new Date(agora().getTime() - timeoutMinutes * 60 * 1000);


      // Encerrar todas as conversas não finalizadas que estão inativas há X minutos
      // Status a fechar: 'new', 'assigned', 'in-progress'
      // Também limpa assignedAgentId para que cliente possa ser atendido novamente
      const result = await db
        .update(chatConversations)
        .set({ 
          status: 'resolved',
          assignedAgentId: null,
          assignedAgentColor: null,
          updatedAt: agora()
        })
        .where(
          and(
            sql`${chatConversations.status} IN ('new', 'assigned', 'in-progress')`,
            // Conversa ABERTA PELO ATENDENTE nunca e finalizada automaticamente:
            // so o proprio atendente finaliza (botao "Finalizar") ou transfere.
            sql`coalesce(${chatConversations.initiatedBy}::text, 'customer') <> 'user'`,
            // Conversa TRANSFERIDA PELA IA para um humano tambem nao: dali em diante
            // quem finaliza e o atendente que assumiu.
            sql`NOT EXISTS (SELECT 1 FROM system_settings s WHERE s.key = 'ia_transferida:' || ${chatConversations.id})`,
            lt(chatConversations.lastMessageTime, cutoffTime),
            sql`(${chatConversations.lastAttendedAt} IS NULL OR ${chatConversations.lastAttendedAt} < ${cutoffTime})`
          )
        )
        .returning();
      
      // 🤖 Libera a IA nas conversas encerradas (mesma regra da finalizacao manual).
      for (const conv of result) {
        try {
          await db.execute(sql`DELETE FROM system_settings WHERE key IN (${'chat_ai_paused:' + conv.id}, ${'ia_transferida:' + conv.id}, ${'ia_lembrete_ts:' + conv.id})`);
        } catch { /* noop */ }
      }
      // 🏷️ Remove as etiquetas (inclui a etiqueta pessoal do atendente) das conversas finalizadas por inatividade
      for (const conv of result) {
        try { await db.execute(sql`DELETE FROM chat_conversation_labels WHERE conversation_id = ${conv.id}`); } catch (e: any) { console.warn('⚠️ [AUTO-LABEL] erro ao limpar etiquetas na auto-finalização:', e?.message || e); }
      }
      // 🧹 Sweep de consistência: nenhuma conversa finalizada deve manter etiquetas (limpa também o histórico antigo)
      try { await db.execute(sql`DELETE FROM chat_conversation_labels WHERE conversation_id IN (SELECT id FROM chat_conversations WHERE status = 'resolved')`); } catch (e: any) { console.warn('⚠️ [AUTO-LABEL] erro no sweep de etiquetas de conversas finalizadas:', e?.message || e); }
      
      if (result.length > 0) {
        console.log(`⏰ [INACTIVE-CONV] ${result.length} conversa(s) encerrada(s) por inatividade (${timeoutMinutes} min)`);
        result.forEach(conv => {
          console.log(`   📌 Conversa ${conv.id} (${conv.customerPhone}) finalizada - atendente desvinculado`);
        });
      }
      
      return {
        count: result.length,
        conversations: result.map(c => ({
          id: c.id,
          customerPhone: c.customerPhone || '',
          customerName: c.customerName || ''
        }))
      };
    } catch (error) {
      console.error(`❌ [INACTIVE-CONV] Erro ao encerrar conversas inativas:`, error);
      return { count: 0, conversations: [] };
    }
  }
  
  // Chat Customers operations
  async getChatCustomers(): Promise<ChatCustomer[]> {
    return await db.select().from(chatCustomers);
  }
  
  async getChatCustomer(id: string): Promise<ChatCustomer | undefined> {
    const [customer] = await db.select().from(chatCustomers).where(eq(chatCustomers.id, id));
    return customer;
  }
  
  async createChatCustomer(customerData: InsertChatCustomer): Promise<ChatCustomer> {
    // 🔧 Normalizar telefone ao criar
    const normalizedData = {
      ...customerData,
      phone: this.normalizePhoneForStorage(customerData.phone)
    };
    const [customer] = await db.insert(chatCustomers).values(normalizedData).returning();
    return customer;
  }
  
  async updateChatCustomer(id: string, customerData: UpdateChatCustomer): Promise<ChatCustomer> {
    const [customer] = await db
      .update(chatCustomers)
      .set(customerData)
      .where(eq(chatCustomers.id, id))
      .returning();
    return customer;
  }

  async getChatCustomerByPhone(phone: string): Promise<ChatCustomer | undefined> {
    // 🔧 Normalizar telefone na busca
    let normalizedPhone = this.normalizePhoneForStorage(phone);
    console.log(`🔍 [getChatCustomerByPhone] Buscando cliente com número: ${normalizedPhone}`);
    
    // Buscar cliente direto pelo número normalizado
    let [customer] = await db.select().from(chatCustomers).where(eq(chatCustomers.phone, normalizedPhone));
    if (customer) {
      console.log(`✅ [getChatCustomerByPhone] Cliente encontrado direto: ${customer.id}`);
      return customer;
    }
    
    // Se não encontrou, buscar mapeamento de números alternativos
    console.log(`🔄 [getChatCustomerByPhone] Cliente não encontrado. Buscando mapeamento de números alternativos...`);
    try {
      const [mapping] = await db.select().from(phoneNumberMappings)
        .where(and(
          eq(phoneNumberMappings.alternativePhone, normalizedPhone),
          eq(phoneNumberMappings.isActive, true)
        ));
      
      if (mapping) {
        console.log(`📍 [getChatCustomerByPhone] Mapeamento encontrado: ${normalizedPhone} -> ${mapping.canonicalPhone}`);
        normalizedPhone = mapping.canonicalPhone;
        // Buscar com o número canônico
        [customer] = await db.select().from(chatCustomers).where(eq(chatCustomers.phone, normalizedPhone));
        if (customer) {
          console.log(`✅ [getChatCustomerByPhone] Cliente encontrado via mapeamento: ${customer.id}`);
          return customer;
        }
      }
    } catch (err) {
      console.warn(`⚠️ [getChatCustomerByPhone] Erro ao buscar mapeamento:`, err);
    }
    
    console.log(`❌ [getChatCustomerByPhone] Cliente não encontrado para: ${normalizedPhone}`);
    return undefined;
  }
  
  private normalizePhoneForStorage(phone: string): string {
    if (!phone) return '';
    let digitsOnly = phone.replace(/\D/g, '');
    if (digitsOnly.startsWith('55')) {
      digitsOnly = digitsOnly.slice(2);
    }
    while (digitsOnly.length > 11) {
      digitsOnly = digitsOnly.slice(-11);
    }
    return `55${digitsOnly.slice(-11)}`;
  }

  async getChatConversationByCustomerId(customerId: string): Promise<ChatConversation | undefined> {
    const [conversation] = await db
      .select()
      .from(chatConversations)
      .where(eq(chatConversations.customerId, customerId));
    return conversation;
  }
  
  // Obter conversas em andamento agrupadas por agente
  async getConversationsCountByAgent(): Promise<Array<{ agentId: string | null; agentName: string | null; count: number; conversations: ChatConversation[] }>> {
    const conversations = await db
      .select()
      .from(chatConversations)
      .where(eq(chatConversations.status, 'in-progress' as any));
    
    // Agrupar por agente
    const grouped = new Map<string | null, ChatConversation[]>();
    for (const conv of conversations) {
      const key = conv.agentId || 'unassigned';
      if (!grouped.has(key)) {
        grouped.set(key, []);
      }
      grouped.get(key)!.push(conv);
    }

    // Buscar nomes dos agentes
    const agents = await db.select().from(chatAgents);
    const result = Array.from(grouped.entries()).map(([agentId, convs]) => {
      const agent = agents.find(a => a.id === agentId);
      return {
        agentId: agentId === 'unassigned' ? null : agentId,
        agentName: agent?.name || (agentId === 'unassigned' ? 'Sem Atribução' : 'Desconhecido'),
        count: convs.length,
        conversations: convs
      };
    });

    return result;
  }

  // Transferir conversa para outro agente
  async transferConversation(conversationId: string, newAgentId: string): Promise<ChatConversation> {
    const [conversation] = await db
      .update(chatConversations)
      .set({ 
        agentId: newAgentId,
        updatedAt: agora()
      })
      .where(eq(chatConversations.id, conversationId))
      .returning();
    
    console.log(`✅ [TRANSFER] Conversa ${conversationId} transferida para agente ${newAgentId}`);
    return conversation;
  }

  // Obter stats detalhados de todos os agentes ATIVOS
  async getAgentDetailedStats(): Promise<Array<{ 
    id: string; 
    name: string; 
    email: string;
    status: string;
    color: string;
    lastActivity?: Date;
    messagesAnswered: number;
    messagesToRespond: number;
  }>> {
    // Apenas agentes ativos (cadastrados e ativos no Integra)
    const agents = await db.select().from(chatAgents).where(eq(chatAgents.isActive, true));
    const conversations = await db.select().from(chatConversations);
    const messages = await db.select().from(chatMessages);

    // 🕒 Início do dia vigente no fuso America/Sao_Paulo (BRT, UTC-3) — "Respondidas" zera na virada do dia
    const brtDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const startOfTodayBRT = new Date(`${brtDate}T00:00:00-03:00`);

    // 📌 Última mensagem de cada conversa (para detectar conversas aguardando resposta do atendente)
    const latestMsgByConv = new Map<string, any>();
    for (const m of messages) {
      const prev = latestMsgByConv.get(m.conversationId);
      if (!prev || (m.createdAt && prev.createdAt && new Date(m.createdAt as any) > new Date(prev.createdAt))) {
        latestMsgByConv.set(m.conversationId, m);
      }
    }

    return agents.map((agent, index) => {
      // 🔗 IDs que representam este atendente: o envio grava senderId = user.id; a distribuição usa chat_agents.id
      const ownIds = new Set([agent.id, agent.userId].filter(Boolean) as string[]);

      // 🔍 Conversas do agente — a atribuição usa assignedAgentId (agentId como fallback legado)
      const agentConversations = conversations.filter(c =>
        (c.assignedAgentId && ownIds.has(c.assignedAgentId)) ||
        (c.agentId && ownIds.has(c.agentId))
      );

      // ✅ RESPONDIDAS (dia vigente / BRT): mensagens de resposta enviadas pelo atendente HOJE — zera à meia-noite
      const answeredToday = messages.filter(m =>
        m.senderType === 'agent' &&
        ownIds.has(m.senderId) &&
        m.createdAt && new Date(m.createdAt as any) >= startOfTodayBRT
      );

      // 📥 A RESPONDER: conversas em andamento (não resolvidas) do atendente cuja ÚLTIMA mensagem é do cliente — independe do dia
      const awaitingReply = agentConversations.filter(c => {
        if (c.status === 'resolved') return false;
        const last = latestMsgByConv.get(c.id);
        return !!last && last.senderType === 'customer';
      });

      // 🎨 Cor do atendente baseada no índice (consistente com chat-distribution-service)
      const agentColor = AGENT_COLORS[index % AGENT_COLORS.length];

      return {
        id: agent.id,
        name: agent.name,
        email: agent.email,
        status: agent.status === 'online' ? 'online' : 'offline',
        color: agentColor,
        lastActivity: agent.lastSeenAt,
        messagesAnswered: answeredToday.length,
        messagesToRespond: awaitingReply.length
      };
    });
  }

  // Chat Conversations operations
  async getChatConversations(): Promise<ChatConversation[]> {
    return await db.select().from(chatConversations).orderBy(desc(chatConversations.lastMessageTime));
  }
  
  async getChatConversation(id: string): Promise<ChatConversation | undefined> {
    const [conversation] = await db.select().from(chatConversations).where(eq(chatConversations.id, id));
    return conversation;
  }

  async getChatConversationByPhone(phone: string): Promise<ChatConversation | undefined> {
    const [conversation] = await db.select().from(chatConversations).where(eq(chatConversations.customerPhone, phone));
    return conversation;
  }

  async createChatConversation(conversationData: InsertChatConversation): Promise<ChatConversation> {
    const [conversation] = await db.insert(chatConversations).values(conversationData).returning();
    return conversation;
  }
  
  async updateChatConversation(id: string, conversationData: UpdateChatConversation): Promise<ChatConversation> {
    const [conversation] = await db
      .update(chatConversations)
      .set(conversationData)
      .where(eq(chatConversations.id, id))
      .returning();
    return conversation;
  }

  async upsertChatConversation(conversationData: InsertChatConversation): Promise<ChatConversation> {
    const now = agora();
    // Se customerPhone está definido, tenta buscar conversa existente
    if (conversationData.customerPhone) {
      // 🔧 UNIFICAÇÃO: Buscar por variações do número (com/sem 9)
      const phone = conversationData.customerPhone;
      let digitsOnly = phone.replace(/\D/g, '');
      
      // IDs conhecidos que devem ser mapeados ANTES da busca
      const idMappings: { [key: string]: string } = {
        '5550575396912': '5562996353860',
        '5504884295924': '5562995782812',
        '5504884295924@s.whatsapp.net': '5562995782812',
        '173250575396912': '5562996353860',
        '50575396912': '5562996353860',
        '04884295924': '5562995782812',
        '5550575396012': '5562996353860'
      };
      
      let targetPhone = phone;
      if (idMappings[digitsOnly]) {
        targetPhone = idMappings[digitsOnly];
        digitsOnly = targetPhone.replace(/\D/g, '');
      }
      
      if (digitsOnly.startsWith('55')) digitsOnly = digitsOnly.slice(2);
      
      const variants = [
        `55${digitsOnly}`, // Original
      ];
      
      // Se tem 11 dígitos (DDD + 9 + número), adicionar variante sem o 9
      if (digitsOnly.length === 11 && digitsOnly[2] === '9') {
        variants.push(`55${digitsOnly.slice(0, 2)}${digitsOnly.slice(3)}`);
      } 
      // Se tem 10 dígitos (DDD + número), adicionar variante com o 9
      else if (digitsOnly.length === 10) {
        variants.push(`55${digitsOnly.slice(0, 2)}9${digitsOnly.slice(2)}`);
      }

      console.log(`🔍 [UPSERT-CONV] Buscando variantes de ${phone} (target: ${targetPhone}):`, variants);

      const existing = await db
        .select()
        .from(chatConversations)
        .where(inArray(chatConversations.customerPhone, variants))
        .limit(1);
      
      if (existing.length > 0) {
        // Atualizar conversa existente (usando o ID original para manter o diálogo)
        const [updated] = await db
          .update(chatConversations)
          .set({
            ...conversationData,
            customerPhone: existing[0].customerPhone, // Mantém o telefone que já estava no banco para evitar trocas
            updatedAt: now,
            lastMessageTime: conversationData.lastMessageTime || now
          })
          .where(eq(chatConversations.id, existing[0].id))
          .returning();
        return updated;
      }
    }
    
    // Criar nova conversa
    const [conversation] = await db.insert(chatConversations).values({
      ...conversationData,
      createdAt: now,
      updatedAt: now,
      lastMessageTime: conversationData.lastMessageTime || now
    }).returning();
    return conversation;
  }
  
  // Chat Messages operations
  async getChatMessages(conversationId: string): Promise<ChatMessage[]> {
    const messages = await db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.conversationId, conversationId))
      .orderBy(chatMessages.createdAt); // Ordenar cronologicamente por data de criação (crescente)
    
    // DEBUG: Verificar ordenação
    if (messages.length > 0) {
      console.log(`📊 [MESSAGES-ORDER] Conversa ${conversationId}: ${messages.length} mensagens | Primeira: ${messages[0].createdAt} | Última: ${messages[messages.length-1].createdAt}`);
    }
    
    return messages;
  }
  
  async getChatMessageByExternalId(externalId: string): Promise<ChatMessage | undefined> {
    const [message] = await db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.externalId, externalId))
      .limit(1);
    return message;
  }
  
  async createChatMessage(messageData: InsertChatMessage): Promise<ChatMessage> {
    // 🪞 ESPELHO WHATSAPP: Inserir com proteção contra race conditions
    // Se mensagem com mesmo externalId já existe, retorna a existente sem erro
    if (messageData.externalId) {
      try {
        // Tentar inserir diretamente - o índice único irá rejeitar duplicatas
        const [message] = await db.insert(chatMessages).values(messageData).returning();
        return message;
      } catch (error: any) {
        // Se for erro de duplicata (código 23505 = unique_violation), buscar existente
        if (error.code === '23505' && error.constraint?.includes('external_id')) {
          console.log(`⏭️  [STORAGE] Mensagem duplicada (race condition), buscando existente: ${messageData.externalId}`);
          const existing = await db
            .select()
            .from(chatMessages)
            .where(eq(chatMessages.externalId, messageData.externalId))
            .limit(1);
          
          if (existing.length > 0) {
            return existing[0];
          }
        }
        // Re-lançar outros erros
        throw error;
      }
    }
    
    // Fallback para mensagens sem externalId (mensagens internas do sistema)
    const [message] = await db.insert(chatMessages).values(messageData).returning();
    return message;
  }

  // 🟢 Atualizar status de leitura de mensagem
  async updateChatMessage(id: string, updates: Partial<ChatMessage>): Promise<ChatMessage> {
    const [message] = await db
      .update(chatMessages)
      .set(updates)
      .where(eq(chatMessages.id, id))
      .returning();
    return message;
  }

  // 🟢 Incrementar contador de mensagens não lidas
  async incrementUnreadCount(conversationId: string): Promise<ChatConversation> {
    const [conversation] = await db
      .update(chatConversations)
      .set({
        unreadCount: sql`${chatConversations.unreadCount} + 1`
      })
      .where(eq(chatConversations.id, conversationId))
      .returning();
    return conversation;
  }

  // 🟢 Resetar contador de mensagens não lidas
  async resetUnreadCount(conversationId: string): Promise<ChatConversation> {
    const [conversation] = await db
      .update(chatConversations)
      .set({ unreadCount: 0 })
      .where(eq(chatConversations.id, conversationId))
      .returning();
    return conversation;
  }
  
  // Chat Products operations
  async getChatProducts(): Promise<ChatProduct[]> {
    return await db.select().from(chatProducts).where(eq(chatProducts.isActive, true));
  }
  
  async createChatProduct(productData: InsertChatProduct): Promise<ChatProduct> {
    const [product] = await db.insert(chatProducts).values(productData).returning();
    return product;
  }
  
  async updateChatProduct(id: string, productData: Partial<InsertChatProduct>): Promise<ChatProduct> {
    const [product] = await db
      .update(chatProducts)
      .set(productData)
      .where(eq(chatProducts.id, id))
      .returning();
    return product;
  }
  
  // Chat Quick Messages operations
  async getChatQuickMessages(): Promise<ChatQuickMessage[]> {
    return await db.select().from(chatQuickMessages).where(eq(chatQuickMessages.isActive, true)).orderBy(chatQuickMessages.sortOrder);
  }
  
  async getChatQuickMessage(id: string): Promise<ChatQuickMessage | undefined> {
    const [message] = await db.select().from(chatQuickMessages).where(eq(chatQuickMessages.id, id));
    return message;
  }
  
  async createChatQuickMessage(messageData: InsertChatQuickMessage): Promise<ChatQuickMessage> {
    const [message] = await db.insert(chatQuickMessages).values(messageData).returning();
    return message;
  }
  
  async updateChatQuickMessage(id: string, messageData: Partial<InsertChatQuickMessage>): Promise<ChatQuickMessage> {
    const [message] = await db
      .update(chatQuickMessages)
      .set({ ...messageData, updatedAt: agora() })
      .where(eq(chatQuickMessages.id, id))
      .returning();
    return message;
  }
  
  async deleteChatQuickMessage(id: string): Promise<void> {
    await db.update(chatQuickMessages).set({ isActive: false }).where(eq(chatQuickMessages.id, id));
  }
  
  // Chat Orders operations
  async getChatOrders(): Promise<ChatOrder[]> {
    return await db.select().from(chatOrders).orderBy(desc(chatOrders.createdAt));
  }
  
  async createChatOrder(orderData: InsertChatOrder): Promise<ChatOrder> {
    const [order] = await db.insert(chatOrders).values(orderData).returning();
    return order;
  }
  
  async updateChatOrder(id: string, orderData: Partial<InsertChatOrder>): Promise<ChatOrder> {
    const [order] = await db
      .update(chatOrders)
      .set({ ...orderData, updatedAt: agora() })
      .where(eq(chatOrders.id, id))
      .returning();
    return order;
  }
  
  // Chat Deliveries operations
  async getChatDeliveries(): Promise<ChatDelivery[]> {
    return await db.select().from(chatDeliveries).orderBy(desc(chatDeliveries.createdAt));
  }
  
  async createChatDelivery(deliveryData: InsertChatDelivery): Promise<ChatDelivery> {
    const [delivery] = await db.insert(chatDeliveries).values(deliveryData).returning();
    return delivery;
  }
  
  async updateChatDelivery(id: string, deliveryData: Partial<InsertChatDelivery>): Promise<ChatDelivery> {
    const [delivery] = await db
      .update(chatDeliveries)
      .set({ ...deliveryData, updatedAt: agora() })
      .where(eq(chatDeliveries.id, id))
      .returning();
    return delivery;
  }
  
  // Chat Reports operations
  async createChatReport(reportData: InsertChatReport): Promise<ChatReport> {
    const [report] = await db.insert(chatReports).values(reportData).returning();
    return report;
  }
  
  async getChatReports(): Promise<ChatReport[]> {
    return await db.select().from(chatReports).orderBy(desc(chatReports.createdAt));
  }
  
  // Chat Audit Log operations
  async createChatAuditLog(logData: InsertChatAuditLog): Promise<ChatAuditLog> {
    const [log] = await db.insert(chatAuditLog).values(logData).returning();
    return log;
  }
  
  // WhatsApp Analysis operations
  async createWhatsappAnalysis(analysisData: InsertWhatsappConversationAnalysis): Promise<WhatsappConversationAnalysis> {
    const [analysis] = await db.insert(whatsappConversationAnalysis).values(analysisData).returning();
    return analysis;
  }
  
  async getWhatsappAnalyses(): Promise<WhatsappConversationAnalysis[]> {
    return await db.select().from(whatsappConversationAnalysis).orderBy(desc(whatsappConversationAnalysis.createdAt));
  }
  
  // Knowledge Base operations
  async createKnowledgeBase(kbData: InsertKnowledgeBase): Promise<KnowledgeBase> {
    const [kb] = await db.insert(knowledgeBase).values(kbData).returning();
    return kb;
  }
  
  async getKnowledgeBase(): Promise<KnowledgeBase[]> {
    return await db.select().from(knowledgeBase).where(eq(knowledgeBase.isActive, true)).orderBy(desc(knowledgeBase.createdAt));
  }

  // Sync chat history from Evolution API
  async syncChatHistory(
    customerPhone: string,
    customerName: string,
    messages: any[]
  ): Promise<{ conversationId: string; messageCount: number }> {
    // Get or create chat customer
    let chatCustomer = await db
      .select()
      .from(chatCustomers)
      .where(eq(chatCustomers.phone, customerPhone))
      .limit(1)
      .then(rows => rows[0]);

    if (!chatCustomer) {
      const [newCustomer] = await db
        .insert(chatCustomers)
        .values({
          phone: customerPhone,
          name: customerName,
          isActive: true
        })
        .returning();
      chatCustomer = newCustomer;
    }

    // Get or create conversation
    let conversation = await db
      .select()
      .from(chatConversations)
      .where(eq(chatConversations.chatCustomerId, chatCustomer.id))
      .limit(1)
      .then(rows => rows[0]);

    if (!conversation) {
      const [newConversation] = await db
        .insert(chatConversations)
        .values({
          chatCustomerId: chatCustomer.id,
          status: 'active',
          lastMessageAt: agora(),
          isRead: false
        })
        .returning();
      conversation = newConversation;
    }

    // Insert messages (avoid duplicates by messageId)
    let messageCount = 0;
    for (const msg of messages) {
      try {
        const existingMsg = await db
          .select()
          .from(chatMessages)
          .where(eq(chatMessages.messageId, msg.key?.id || `msg-${Date.now()}`))
          .limit(1)
          .then(rows => rows[0]);

        if (!existingMsg) {
          const isFromMe = msg.key?.fromMe || false;
          const text = msg.message?.conversation || msg.message?.extendedTextMessage?.text || '[Mensagem de mídia]';
          
          await db.insert(chatMessages).values({
            conversationId: conversation.id,
            content: text,
            messageId: msg.key?.id || `msg-${Date.now()}`,
            senderPhone: isFromMe ? 'honest_sucos' : customerPhone,
            isRead: true, // Mark old messages as read
            messageType: 'text',
            createdAt: new Date(msg.messageTimestamp ? msg.messageTimestamp * 1000 : Date.now())
          });
          messageCount++;
        }
      } catch (error) {
        console.error('Erro ao inserir mensagem de sincronização:', error);
      }
    }

    return {
      conversationId: conversation.id,
      messageCount
    };
  }

  // ============================================================================
  // Active Customers operations
  // ============================================================================
  
  async getActiveCustomers(): Promise<ActiveCustomer[]> {
    return await db.select().from(activeCustomers).where(eq(activeCustomers.isActive, true)).orderBy(desc(activeCustomers.createdAt));
  }
  
  async getActiveCustomersWithVisits(): Promise<ActiveCustomerWithVisits[]> {
    try {
      const active = await db.select().from(activeCustomers).where(eq(activeCustomers.isActive, true));
      
      if (active.length === 0) return [];
      
      // Buscar clientes associados COM JOIN de vendedores (otimizado - single query)
      const customerIds = active.map(ac => ac.customerId).filter((id) => id != null) as string[];
      const customerMap = new Map<string, any>();
      
      // Data de hoje em Brasília (sem timezone issues)
      const todayBrasilia = dataCalendario(hojeBR());
      const todayYear = todayBrasilia.getFullYear();
      const todayMonth = String(todayBrasilia.getMonth() + 1).padStart(2, '0');
      const todayDay = String(todayBrasilia.getDate()).padStart(2, '0');
      const todayStr = `${todayYear}-${todayMonth}-${todayDay}`;
      
      const today = new Date(todayStr);
      today.setHours(0, 0, 0, 0);
      
      // Mapas para positivação, última atividade e totais mensais
      let positivationMap = new Map<string, boolean>();
      let lastActivityMap = new Map<string, Date>();
      let monthlyTotalsMap = new Map<string, { previousMonth: number; currentMonth: number }>();
      let avg3mMap = new Map<string, number>();

      // Buscar instância Omie padrão para fallback de clientes sem omieInstanceId
      let defaultOmieInstanceId: string | null = null;
      try {
        const [defaultInstance] = await db.select().from(omieInstances).where(eq(omieInstances.isDefault, true));
        if (defaultInstance) {
          defaultOmieInstanceId = defaultInstance.id;
        } else {
          // Se não há padrão, pegar a primeira instância ativa
          const [firstActive] = await db.select().from(omieInstances).where(eq(omieInstances.isActive, true));
          if (firstActive) defaultOmieInstanceId = firstActive.id;
        }
      } catch (e) {
        // silently ignore
      }
      
      if (customerIds.length > 0) {
        try {
          // 1. Buscar TODOS os vendedores de uma vez
          const customersData = await db.select().from(customers).where(inArray(customers.id, customerIds));
          // Condição de pagamento (payment_method/boleto_days/collection_discount/payment_installments):
          // NÃO está no schema drizzle de customers, então o select acima não a traz. Busca via SQL
          // cru para o modal de edição de Clientes Ativos exibir a forma de pagamento salva.
          const _pmMap = new Map<string, any>();
          try {
            const _pmRows: any = await db.execute(sql`SELECT id, payment_method AS "paymentMethod", boleto_days AS "boletoDays", collection_discount AS "collectionDiscount", payment_installments AS "paymentInstallments" FROM customers WHERE id IN (${sql.join(customerIds.map((x) => sql`${x}`), sql`, `)})`);
            for (const _r of (((_pmRows as any).rows) || [])) _pmMap.set(String(_r.id), _r);
          } catch (e) { /* colunas garantidas no boot; ignora se ausentes */ }
          const sellerIds = Array.from(new Set(customersData.map(c => c.sellerId).filter(Boolean)));
          
          let sellerMap = new Map<string, string>();
          if (sellerIds.length > 0) {
            const sellersData = await db.select().from(users).where(inArray(users.id, sellerIds));
            for (const seller of sellersData) {
              const firstName = seller.firstName?.trim() || '';
              const lastName = seller.lastName?.trim() || '';
              const sellerName = firstName || lastName
                ? `${firstName} ${lastName}`.trim()
                : seller.email?.split('@')[0] || seller.email || 'Desconhecido';
              sellerMap.set(seller.id, sellerName);
            }
          }
          
          // 2. Mapear clientes com nomes de vendedores
          for (const c of customersData) {
            const sellerName = c.sellerId ? sellerMap.get(c.sellerId) : undefined;
            customerMap.set(c.id, { ...c, ...(_pmMap.get(c.id) || {}), sellerName });
          }
          
          // 3. Buscar positivações do mês atual através dos faturamentos (billings)
          const currentMonthStart = dataCalendario(hojeBR());
          currentMonthStart.setDate(1);
          currentMonthStart.setHours(0, 0, 0, 0);
          
          const currentMonthEnd = dataCalendario(hojeBR());
          currentMonthEnd.setMonth(currentMonthEnd.getMonth() + 1);
          currentMonthEnd.setDate(0);
          currentMonthEnd.setHours(23, 59, 59, 999);
          
          // Buscar códigos Omie dos clientes
          const customerOmieCodes = customersData
            .map(c => c.omieClientCode)
            .filter((code): code is string => !!code);
          
          if (customerOmieCodes.length > 0) {
            // Buscar positivações
            const positivations = await db
              .select({
                omieCustomerCode: billings.omieCustomerCode,
                count: sql<number>`COUNT(*)`.mapWith(Number),
              })
              .from(billings)
              .where(
                and(
                  inArray(billings.omieCustomerCode, customerOmieCodes),
                  isNotNull(billings.invoiceDate),
                  gte(billings.invoiceDate, currentMonthStart),
                  sql`${billings.invoiceDate} <= ${currentMonthEnd}`,
                  eq(billings.isCancelled, false),
                  sql`${billings.totalValue} > 0`
                )
              )
              .groupBy(billings.omieCustomerCode);
            
            // Criar mapa: omieCustomerCode -> true/false
            const omieCodePositivationMap = new Map(
              positivations.map(p => [p.omieCustomerCode, p.count > 0])
            );
            
            // Converter para customerId -> true/false
            for (const c of customersData) {
              if (c.omieClientCode) {
                positivationMap.set(c.id, omieCodePositivationMap.get(c.omieClientCode) || false);
              }
            }
            
            // Buscar última atividade (última fatura)
            // dez/2026 (lentidão no celular): antes trazia TODAS as faturas desses clientes com
            // TODAS as colunas (inclusive a lista de produtos) só para pegar a data mais recente.
            // Agora o banco devolve direto a maior data por cliente (mesmo resultado, bem mais leve).
            const lastBillings = await db
              .select({
                omieCustomerCode: billings.omieCustomerCode,
                invoiceDate: sql<any>`MAX(${billings.invoiceDate})`,
              })
              .from(billings)
              .where(
                and(
                  inArray(billings.omieCustomerCode, customerOmieCodes),
                  isNotNull(billings.invoiceDate),
                  eq(billings.isCancelled, false),
                  sql`${billings.totalValue} > 0`
                )
              )
              .groupBy(billings.omieCustomerCode);
            
            // Uma linha por omieCustomerCode, já com a fatura mais recente
            const omieLastActivityMap = new Map<string, Date>();
            for (const billing of lastBillings) {
              if (billing.omieCustomerCode && billing.invoiceDate && !omieLastActivityMap.has(billing.omieCustomerCode)) {
                const _d = billing.invoiceDate instanceof Date ? billing.invoiceDate : new Date(billing.invoiceDate);
                if (!isNaN(_d.getTime())) omieLastActivityMap.set(billing.omieCustomerCode, _d);
              }
            }
            
            // Converter de omieCustomerCode para customerId
            for (const c of customersData) {
              if (c.omieClientCode && omieLastActivityMap.has(c.omieClientCode)) {
                lastActivityMap.set(c.id, omieLastActivityMap.get(c.omieClientCode)!);
              }
            }
            
            // 4. Buscar totais de compras do mês anterior e atual
            const previousMonthStart = new Date(currentMonthStart);
            previousMonthStart.setMonth(previousMonthStart.getMonth() - 1);
            
            const previousMonthEnd = new Date(currentMonthStart);
            previousMonthEnd.setDate(previousMonthEnd.getDate() - 1);
            previousMonthEnd.setHours(23, 59, 59, 999);
            
            // Totais do mês anterior
            const customerIds = customersData.map((c: any) => c.id).filter(Boolean);

      const previousMonthTotals = customerIds.length ? await db
        .select({
          customerId: billingPipeline.customerId,
          total: sql<number>`COALESCE(SUM(${billingPipeline.saleValue}), 0)`.mapWith(Number),
        })
        .from(billingPipeline)
        .where(and(
          inArray(billingPipeline.customerId, customerIds),
          gte(billingPipeline.createdAt, previousMonthStart),
          sql`${billingPipeline.createdAt} <= ${previousMonthEnd}`,
        ))
        .groupBy(billingPipeline.customerId) : [];

      const currentMonthTotals = customerIds.length ? await db
        .select({
          customerId: billingPipeline.customerId,
          total: sql<number>`COALESCE(SUM(${billingPipeline.saleValue}), 0)`.mapWith(Number),
        })
        .from(billingPipeline)
        .where(and(
          inArray(billingPipeline.customerId, customerIds),
          gte(billingPipeline.createdAt, currentMonthStart),
          sql`${billingPipeline.createdAt} <= ${currentMonthEnd}`,
        ))
        .groupBy(billingPipeline.customerId) : [];

      const previousMonthMap = new Map(previousMonthTotals.map((p: any) => [p.customerId, p.total]));
      const currentMonthMap = new Map(currentMonthTotals.map((p: any) => [p.customerId, p.total]));

      for (const c of customersData) {
        const prevTotal = previousMonthMap.get(c.id) || 0;
        const currTotal = currentMonthMap.get(c.id) || 0;
        monthlyTotalsMap.set(c.id, { previousMonth: prevTotal, currentMonth: currTotal });
      }

      // POSITIVAÇÃO do mês (comprou no mês) — abrangente e incluindo faturas do INTEGRA 1.0.
      // Fonte: billing_pipeline (venda registrada no 2.0) OU receivables (todo faturamento vira
      // recebível; a tabela receivables é sincronizada do 1.0 e também nativa do 2.0).
      try {
        const recMonth = await db
          .select({ customerId: receivables.customerId, customerDocument: receivables.customerDocument })
          .from(receivables)
          .where(and(
            gte(receivables.issueDate, currentMonthStart),
            sql`${receivables.issueDate} <= ${currentMonthEnd}`,
            sql`${receivables.amount}::numeric > 0`,
            sql`${receivables.status} <> 'cancelada'`,
          ));
        const recIds = new Set<string>();
        const recDocs = new Set<string>();
        for (const r of recMonth) {
          if (r.customerId) recIds.add(String(r.customerId));
          const d = String(r.customerDocument || '').replace(/\D/g, '');
          if (d.length >= 11) recDocs.add(d);
        }
        for (const c of customersData) {
          const byPipeline = (currentMonthMap.get(c.id) || 0) > 0;
          const byRecId = recIds.has(String(c.id));
          const doc = String((c as any).cnpj || '').replace(/\D/g, '') || String((c as any).cpf || '').replace(/\D/g, '');
          const byRecDoc = doc.length >= 11 && recDocs.has(doc);
          positivationMap.set(c.id, byPipeline || byRecId || byRecDoc);
        }
      } catch (e: any) { console.warn('positivação (receivables) falhou:', e?.message); }

      // MÉDIA de vendas dos ÚLTIMOS 3 MESES (por cliente) — inclui faturas do 1.0.
      // Fonte: receivables (1 recebível por faturamento → sem dupla contagem; sincronizado do 1.0 + nativo do 2.0).
      try {
        const threeStart = dataCalendario(hojeBR()); threeStart.setMonth(threeStart.getMonth() - 3); threeStart.setHours(0, 0, 0, 0);
        const rec3 = await db
          .select({ customerId: receivables.customerId, customerDocument: receivables.customerDocument, amount: receivables.amount })
          .from(receivables)
          .where(and(
            gte(receivables.issueDate, threeStart),
            sql`${receivables.amount}::numeric > 0`,
            sql`${receivables.status} <> 'cancelada'`,
          ));
        const docToId = new Map<string, string>();
        const idSet = new Set<string>();
        for (const c of customersData) {
          idSet.add(String(c.id));
          const d = String((c as any).cnpj || '').replace(/\D/g, '') || String((c as any).cpf || '').replace(/\D/g, '');
          if (d.length >= 11 && !docToId.has(d)) docToId.set(d, c.id);
        }
        const sum3 = new Map<string, number>();
        for (const r of rec3) {
          let key: string | null = null;
          if (r.customerId && idSet.has(String(r.customerId))) key = String(r.customerId);
          else { const d = String(r.customerDocument || '').replace(/\D/g, ''); if (d.length >= 11 && docToId.has(d)) key = docToId.get(d)!; }
          if (key) sum3.set(key, (sum3.get(key) || 0) + Number(r.amount || 0));
        }
        for (const [id, total] of sum3) avg3mMap.set(id, total / 3);
      } catch (e: any) { console.warn('média 3 meses (receivables) falhou:', e?.message); }

      // ÚLTIMA COMPRA (recência) — mesma abrangência da positivação/Mês Atual.
      // Antes vinha SÓ de billings por omieClientCode, então cliente sem código
      // Omie ou faturado via pipeline/1.0 aparecia como "Nunca" mesmo tendo comprado
      // (ex.: SALERNO — Mês Atual > 0 e Última Compra "Nunca"). Agora consideramos a
      // data mais recente entre: billing_pipeline (venda 2.0), receivables (faturamento
      // 1.0 + 2.0, por customerId e por documento) e billings (NF Omie, já carregado acima).
      try {
        const setMax = (id: string, d?: Date | null) => {
          if (!id || !d) return;
          const dt = d instanceof Date ? d : new Date(d as any);
          if (isNaN(dt.getTime())) return;
          const cur = lastActivityMap.get(id);
          if (!cur || dt.getTime() > cur.getTime()) lastActivityMap.set(id, dt);
        };

        // A) billing_pipeline: última venda registrada no 2.0 (mesma fonte do Mês Atual).
        const pipeLast = await db
          .select({ customerId: billingPipeline.customerId, last: sql<any>`MAX(${billingPipeline.createdAt})` })
          .from(billingPipeline)
          .where(and(
            inArray(billingPipeline.customerId, customerIds),
            sql`${billingPipeline.saleValue}::numeric > 0`,
          ))
          .groupBy(billingPipeline.customerId);
        for (const r of pipeLast) setMax(String(r.customerId), r.last);

        // B) receivables por customerId (faturamento 1.0 + 2.0).
        const recLastById = await db
          .select({ customerId: receivables.customerId, last: sql<any>`MAX(${receivables.issueDate})` })
          .from(receivables)
          .where(and(
            inArray(receivables.customerId, customerIds),
            sql`${receivables.amount}::numeric > 0`,
            sql`${receivables.status} <> 'cancelada'`,
          ))
          .groupBy(receivables.customerId);
        for (const r of recLastById) setMax(String(r.customerId), r.last);

        // C) receivables por DOCUMENTO (clientes 1.0 sem customerId vinculado).
        const docToIdLC = new Map<string, string>();
        for (const c of customersData) {
          const d = String((c as any).cnpj || '').replace(/\D/g, '') || String((c as any).cpf || '').replace(/\D/g, '');
          if (d.length >= 11 && !docToIdLC.has(d)) docToIdLC.set(d, c.id);
        }
        const docsLC = Array.from(docToIdLC.keys());
        if (docsLC.length) {
          const recLastByDoc = await db
            .select({
              doc: sql<string>`regexp_replace(${receivables.customerDocument}, '\\D', '', 'g')`,
              last: sql<any>`MAX(${receivables.issueDate})`,
            })
            .from(receivables)
            .where(and(
              sql`regexp_replace(${receivables.customerDocument}, '\\D', '', 'g') IN (${sql.join(docsLC.map((d) => sql`${d}`), sql`, `)})`,
              sql`${receivables.amount}::numeric > 0`,
              sql`${receivables.status} <> 'cancelada'`,
            ))
            .groupBy(sql`regexp_replace(${receivables.customerDocument}, '\\D', '', 'g')`);
          for (const r of recLastByDoc) { const id = docToIdLC.get(String(r.doc)); if (id) setMax(id, r.last); }
        }
      } catch (e: any) { console.warn('última compra (fontes combinadas) falhou:', e?.message); }
          }
        } catch (err) {
          console.warn('Erro ao buscar clientes, continuando sem eles:', err);
        }
      }
      
      // Buscar próximas 3 visitas para cada cliente
      const visitMap = new Map<string, Array<{ date: string; status: string }>>();
      try {
        if (customerIds.length > 0) {
          console.log('🔍 DEBUG: Buscando visitas para', customerIds.length, 'clientes, data:', today);
          
          // Buscar TODAS as visitas futuras (sem limit global que prejudica clientes no final)
          const upcomingVisits = await db.select({
            customerId: visitAgenda.customerId,
            scheduledDate: visitAgenda.scheduledDate,
            visitStatus: visitAgenda.visitStatus,
            isVirtual: visitAgenda.isVirtual
          }).from(visitAgenda)
            .where(and(
              inArray(visitAgenda.customerId, customerIds),
              gte(visitAgenda.scheduledDate, today)
            ))
            .orderBy(asc(visitAgenda.scheduledDate));
          
          console.log('📊 DEBUG: Encontradas', upcomingVisits.length, 'visitas futuras');
          
          // Agrupar por cliente e manter apenas 3 primeiras visitas de cada
          for (const visit of upcomingVisits) {
            if (!visitMap.has(visit.customerId)) {
              visitMap.set(visit.customerId, []);
            }
            const visits = visitMap.get(visit.customerId)!;
            if (visits.length < 3) {
              // Extrair data SEM converter para UTC (usar apenas a data do banco)
              const visitDate = new Date(visit.scheduledDate);
              const year = visitDate.getFullYear();
              const month = String(visitDate.getMonth() + 1).padStart(2, '0');
              const day = String(visitDate.getDate()).padStart(2, '0');
              const dateStr = `${year}-${month}-${day}`;
              visits.push({ date: dateStr, status: visit.visitStatus || 'pending' });
              console.log(`  ✅ Visita adicionada para ${visit.customerId}: ${dateStr}`);
            }
          }
          
          console.log('📍 DEBUG: visitMap tem', visitMap.size, 'clientes com visitas');
          
          // Debug TUTTO PANE
          for (const [custId, visits] of visitMap) {
            const cust = customerMap.get(custId);
            if (cust && (cust.fantasyName?.includes('TUTTO') || cust.name?.includes('TUTTO'))) {
              console.log(`🎯 TUTTO PANE (${custId}): ${visits.length} visitas:`, visits);
            }
          }
        }
      } catch (err) {
        console.error('❌ Erro ao buscar próximas visitas:', err);
      }
      
      // Fallback por DOCUMENTO p/ linhas cujo customerId nao resolve no 2.0 (conflito de identidade 1.0/2.0)
      const _digits = (x: any) => String(x || '').replace(/\D/g, '');
      const customerByDoc = new Map<string, any>();
      try {
        const _unresolved = active.filter((ac) => (!ac.customerId || !customerMap.has(ac.customerId)) && (ac as any).document);
        if (_unresolved.length > 0) {
          const _allUsers = await db.select().from(users);
          const _uById = new Map<string, any>(); const _uByCode = new Map<string, any>();
          const _nm = (u: any) => ((`${u.firstName || ''} ${u.lastName || ''}`.trim()) || (u.email ? String(u.email).split('@')[0] : '') || undefined);
          for (const u of _allUsers) { _uById.set(u.id, u); if ((u as any).omieVendorCode) _uByCode.set(String((u as any).omieVendorCode), u); }
          const _resolveSeller = (sid: any) => { if (!sid) return undefined; const str = String(sid); const u = _uById.get(str) || _uByCode.get(str) || _uByCode.get(str.replace('omie-vendor-', '')); return u ? _nm(u) : undefined; };
          const _allCusts = await db.select().from(customers);
          for (const c of _allCusts) { const d = _digits((c as any).cnpj) || _digits((c as any).cpf); if (d && d.length >= 11 && !customerByDoc.has(d)) customerByDoc.set(d, { ...c, sellerName: c.sellerId ? _resolveSeller(c.sellerId) : undefined }); }
        }
      } catch (e) { /* fallback best-effort */ }

      // Buscar visitas tambem para clientes resolvidos por DOCUMENTO (id diferente de ac.customerId)
      try {
        const effIds = new Set<string>();
        for (const ac of active) {
          let cust = ac.customerId ? customerMap.get(ac.customerId) : undefined;
          if (!cust && (ac as any).document) cust = customerByDoc.get(_digits((ac as any).document));
          const eid = (cust as any)?.id || ac.customerId;
          if (eid && !visitMap.has(eid)) effIds.add(eid);
        }
        if (effIds.size > 0) {
          const extra = await db.select({ customerId: visitAgenda.customerId, scheduledDate: visitAgenda.scheduledDate, visitStatus: visitAgenda.visitStatus })
            .from(visitAgenda)
            .where(and(inArray(visitAgenda.customerId, Array.from(effIds)), gte(visitAgenda.scheduledDate, today)))
            .orderBy(asc(visitAgenda.scheduledDate));
          for (const visit of extra) {
            if (!visitMap.has(visit.customerId)) visitMap.set(visit.customerId, []);
            const vs = visitMap.get(visit.customerId)!;
            if (vs.length < 3) { const d = new Date(visit.scheduledDate); const ds = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; vs.push({ date: ds, status: visit.visitStatus || 'pending' }); }
          }
        }
      } catch (e) { /* best-effort */ }

      // Retornar dados com clientes disponíveis
      const _hojeQuar = hojeBR();
      const result: ActiveCustomerWithVisits[] = active.map((ac) => {
        let customer = ac.customerId ? customerMap.get(ac.customerId) : undefined;
        if (!customer && (ac as any).document) customer = customerByDoc.get(_digits((ac as any).document));
        const _effId = (customer as any)?.id || ac.customerId;
        const visits = _effId ? (visitMap.get(_effId) || []) : [];
        
        // Adicionar dados de positivação e última atividade
        const isPositivated = ac.customerId ? (positivationMap.get(ac.customerId) || false) : false;
        // 🔒 Quarentena (início do fornecimento futuro) SEM compra no mês: fora da positivação até a
        // data de início. Se já comprou, conta normalmente como positivado.
        const _emQuarentena = !isPositivated && (customer ? emQuarentenaNaData((customer as any).serviceStartDate, _hojeQuar) : false);
        const lastActivity = ac.customerId ? lastActivityMap.get(ac.customerId) : undefined;
        const monthlyTotals = ac.customerId ? monthlyTotalsMap.get(ac.customerId) : undefined;
        
        // Debug TUTTO PANE final
        if (customer && (customer.fantasyName?.includes('TUTTO') || customer.name?.includes('TUTTO'))) {
          console.log(`🎯 TUTTO PANE final: ${visits.length} visitas, periodicity=${customer.visitPeriodicity}`);
        }
        
        return {
          ...ac,
          customer: customer ? {
            ...customer,
            // Fallback: se omieInstanceId nulo, usar instância padrão (todos os clientes ativos pertencem a alguma instância)
            omieInstanceId: customer.omieInstanceId || ac.omieInstanceId || defaultOmieInstanceId,
            isPositivatedThisMonth: (_emQuarentena ? null : isPositivated) as any,
            emQuarentena: _emQuarentena,
            lastActivityDate: lastActivity?.toISOString() || null
          } : undefined,
          lastTwoVisits: [],
          nextThreeVisits: visits,
          previousMonthTotal: monthlyTotals?.previousMonth || 0,
          currentMonthTotal: monthlyTotals?.currentMonth || 0,
          last3MonthsAvg: _effId ? (avg3mMap.get(String(_effId)) || 0) : 0
        };
      });

      // CLIENTES ATIVOS: nunca listar cliente INATIVADO. A linha em active_customers pode ficar
      // presa em is_active=true (ex.: inativacao por caminho que nao casou o customer_id, ou o sync
      // do 1.0 reativando active_customers). O status autoritativo e o do proprio cliente resolvido
      // (por id OU por documento): se customer.isActive === false, some da lista. Linhas sem cliente
      // resolvido (nao encontrado de fato) permanecem para reconciliacao.
      const filtered = result.filter((row: any) => !(row.customer && row.customer.isActive === false));

      return filtered;
    } catch (error) {
      console.error('Erro em getActiveCustomersWithVisits:', error);
      return [];
    }
  }
  
  async getActiveCustomer(id: string): Promise<ActiveCustomer | undefined> {
    const [ac] = await db.select().from(activeCustomers).where(eq(activeCustomers.id, id));
    return ac;
  }
  
  async getActiveCustomerByDocument(document: string): Promise<ActiveCustomer | undefined> {
    const normalizedDoc = document.replace(/\D/g, '');
    const [ac] = await db.select().from(activeCustomers).where(eq(activeCustomers.document, normalizedDoc));
    return ac;
  }
  
  async getActiveCustomerByDocumentAndInstance(document: string, omieInstanceId: string | null): Promise<ActiveCustomer | undefined> {
    const normalizedDoc = document.replace(/\D/g, '');
    // Multi-tenant: buscar por documento E instância Omie
    if (omieInstanceId) {
      const [ac] = await db.select().from(activeCustomers).where(
        and(
          eq(activeCustomers.document, normalizedDoc),
          eq(activeCustomers.omieInstanceId, omieInstanceId)
        )
      );
      return ac;
    } else {
      // Se não tem instância, buscar por documento com instância null
      const [ac] = await db.select().from(activeCustomers).where(
        and(
          eq(activeCustomers.document, normalizedDoc),
          isNull(activeCustomers.omieInstanceId)
        )
      );
      return ac;
    }
  }
  
  async createActiveCustomer(customerData: InsertActiveCustomer): Promise<ActiveCustomer> {
    const [ac] = await db.insert(activeCustomers).values(customerData).returning();
    return ac;
  }
  
  async updateActiveCustomer(id: string, customerData: Partial<InsertActiveCustomer>): Promise<ActiveCustomer> {
    const [ac] = await db
      .update(activeCustomers)
      .set({ ...customerData, updatedAt: agora() })
      .where(eq(activeCustomers.id, id))
      .returning();
    return ac;
  }
  
  async deleteActiveCustomer(id: string): Promise<void> {
    await db.delete(activeCustomers).where(eq(activeCustomers.id, id));
  }
  
  async bulkUpsertActiveCustomers(customersList: InsertActiveCustomer[]): Promise<{ added: number; updated: number }> {
    let added = 0;
    let updated = 0;
    
    for (const cust of customersList) {
      const existing = await this.getActiveCustomerByDocument(cust.document);
      if (existing) {
        await db
          .update(activeCustomers)
          .set({
            ...cust,
            isActive: true,
            deactivatedAt: null,
            updatedAt: agora()
          })
          .where(eq(activeCustomers.id, existing.id));
        updated++;
      } else {
        await db.insert(activeCustomers).values(cust);
        added++;
      }
    }
    
    return { added, updated };
  }

  async correctInvalidVisitsForActiveCustomers(): Promise<{ corrected: number; generated: number }> {
    const WEEKDAY_MAP: Record<string, number> = {
      'Seg': 1, 'Ter': 2, 'Qua': 3, 'Qui': 4, 'Sex': 5, 'Sab': 6, 'Dom': 0
    };

    let corrected = 0;
    let generated = 0;

    try {
      const activeCustomersList = await db
        .select()
        .from(activeCustomers)
        .where(eq(activeCustomers.isActive, true));

      const today = dataCalendario(hojeBR());
      today.setHours(0, 0, 0, 0);

      for (const activeCustomer of activeCustomersList) {
        if (!activeCustomer.customerId) continue;

        const customer = await db
          .select()
          .from(customers)
          .where(eq(customers.id, activeCustomer.customerId))
          .then(rows => rows[0]);

        if (!customer || !customer.weekdays) continue;

        let weekdaysArray = [];
        try {
          weekdaysArray = typeof customer.weekdays === 'string' ? JSON.parse(customer.weekdays) : customer.weekdays || [];
        } catch (e) {
          continue;
        }

        if (weekdaysArray.length === 0) continue;

        // Buscar visitas futuras
        const futureVisits = await db
          .select()
          .from(visitAgenda)
          .where(
            and(
              eq(visitAgenda.customerId, activeCustomer.customerId),
              gte(visitAgenda.scheduledDate, today)
            )
          )
          .orderBy(asc(visitAgenda.scheduledDate));

        // Deletar visitas em dias ERRADOS
        for (const visit of futureVisits) {
          const visitDate = new Date(visit.scheduledDate);
          const dayOfWeek = visitDate.getDay();
          const dayNames = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sab'];
          const dayName = dayNames[dayOfWeek];

          if (!weekdaysArray.includes(dayName)) {
            await db.delete(visitAgenda).where(eq(visitAgenda.id, visit.id));
            corrected++;
          }
        }

        // Verificar se precisa regenerar visitas
        const validFutureVisits = await db
          .select()
          .from(visitAgenda)
          .where(
            and(
              eq(visitAgenda.customerId, activeCustomer.customerId),
              gte(visitAgenda.scheduledDate, today)
            )
          );

        if (validFutureVisits.length < 3) {
          const visitsNeeded = 3 - validFutureVisits.length;
          
          let baseDate = today;
          if (validFutureVisits.length > 0) {
            const lastVisit = validFutureVisits[validFutureVisits.length - 1];
            baseDate = new Date(lastVisit.scheduledDate);
            baseDate.setDate(baseDate.getDate() + 1);
          }

          for (let i = 0; i < visitsNeeded; i++) {
            let currentDate = new Date(baseDate);
            let found = false;

            for (let attempt = 0; attempt < 14; attempt++) {
              const dayOfWeek = currentDate.getDay();
              const dayName = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sab'][dayOfWeek];

              if (weekdaysArray.includes(dayName)) {
                const exists = await db
                  .select()
                  .from(visitAgenda)
                  .where(
                    and(
                      eq(visitAgenda.customerId, activeCustomer.customerId),
                      // Sufixo 'Z' obrigatorio: sem ele o V8 parseia no fuso LOCAL do
                      // processo. scheduled_date e DATA DE CALENDARIO (meia-noite UTC).
                      gte(visitAgenda.scheduledDate, new Date(currentDate.toISOString().split('T')[0] + 'T00:00:00Z')),
                      lte(visitAgenda.scheduledDate, new Date(currentDate.toISOString().split('T')[0] + 'T23:59:59Z'))
                    )
                  )
                  .then(rows => rows.length > 0);

                if (!exists) {
                  await db.insert(visitAgenda).values({
                    customerId: activeCustomer.customerId,
                    sellerId: customer.sellerId,
                    scheduledDate: currentDate,
                    routeDay: dayName,
                    recurrenceType: customer.visitPeriodicity || 'semanal',
                    isVirtual: customer.virtualService || false,
                    visitStatus: 'pending',
                    customerName: customer.name,
                    customerLatitude: customer.latitude || null,
                    customerLongitude: customer.longitude || null,
                    customerAddress: customer.address || null,
                    createdAt: agora()
                  });
                  generated++;
                  baseDate = new Date(currentDate);
                  baseDate.setDate(baseDate.getDate() + 1);
                  found = true;
                  break;
                }
              }

              currentDate.setDate(currentDate.getDate() + 1);
            }

            if (!found) break;
          }
        }
      }

      console.log(`✅ [VISIT-CORRECTION] Visitas corrigidas: ${corrected}, regeneradas: ${generated}`);
      return { corrected, generated };
    } catch (error: any) {
      console.error(`❌ Erro ao corrigir visitas:`, error.message);
      return { corrected: 0, generated: 0 };
    }
  }
  
  async deactivateRemovedCustomers(uploadId: string, currentDocuments: string[], scopedInstanceIds?: string[]): Promise<number> {
    const notManual = or(isNull(activeCustomers.uploadId), ne(activeCustomers.uploadId, 'manual-add'));

    if (currentDocuments.length === 0) {
      // Deactivate all (or only scoped instances), but never manually-added customers
      let whereClause: any = and(
        eq(activeCustomers.isActive, true),
        notManual
      );
      if (scopedInstanceIds && scopedInstanceIds.length > 0) {
        whereClause = and(
          eq(activeCustomers.isActive, true),
          notManual,
          inArray(activeCustomers.omieInstanceId, scopedInstanceIds)
        );
      }
      const result = await db
        .update(activeCustomers)
        .set({ isActive: false, deactivatedAt: agora(), updatedAt: agora() })
        .where(whereClause)
        .returning();
      return result.length;
    }
    
    // Get all active within scope that are NOT in the current list
    let queryWhere: any = and(
      eq(activeCustomers.isActive, true),
      notManual // Nunca desativar clientes adicionados manualmente
    );
    if (scopedInstanceIds && scopedInstanceIds.length > 0) {
      // Only deactivate customers from the same instance(s) as the upload
      queryWhere = and(
        eq(activeCustomers.isActive, true),
        notManual,
        or(
          inArray(activeCustomers.omieInstanceId, scopedInstanceIds),
          isNull(activeCustomers.omieInstanceId)
        )
      );
    }
    
    const active = await db.select().from(activeCustomers).where(queryWhere);
    const toDeactivate = active.filter(a => !currentDocuments.includes(a.document));
    
    for (const ac of toDeactivate) {
      await db
        .update(activeCustomers)
        .set({ isActive: false, deactivatedAt: agora(), updatedAt: agora() })
        .where(eq(activeCustomers.id, ac.id));
    }
    
    return toDeactivate.length;
  }
  
  // (E2-D leve, 06/set/2026) Fonte única: cadastro ativo ⇒ está na lista de Clientes Ativos.
  // Religa linha inativa (por id ou documento) ou cria a linha. Nunca desativa ninguém.
  // Roda todo dia 00:00 antes da geração de visitas e é idempotente.
  async syncActiveCustomersFromCadastro(): Promise<{ foraDaLista: number; religados: number; criados: number; semDocumento: number; ponteirosMortos: number }> {
    // (set/2026) Passo 0: linha da lista cujo customer_id NÃO EXISTE em customers.
    // Não é o mesmo que a limpeza por match_status desligada na E2-A: aqui o cadastro
    // apontado simplesmente não existe (nem ativo, nem inativo), então a linha só serve
    // para a geração de visitas produzir agenda órfã. Desativa (não apaga) e deixa trilha.
    const pm: any = await db.execute(sql`
      WITH mortos AS (
        UPDATE active_customers a SET is_active=false, deactivated_at=now(), updated_at=now()
        WHERE a.is_active=true AND a.customer_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM customers c WHERE c.id=a.customer_id)
        RETURNING a.id
      ) SELECT (SELECT count(*) FROM mortos)::int AS n`);
    const ponteirosMortos = Number(((pm.rows || pm) as any[])[0]?.n || 0);

    const r: any = await db.execute(sql`
      WITH ativos AS (
        SELECT c.id, regexp_replace(COALESCE(c.cnpj,c.cpf,''),'[^0-9]','','g') AS doc,
               CASE WHEN COALESCE(c.cpf,'')<>'' THEN 'cpf' ELSE 'cnpj' END AS tipo,
               COALESCE(NULLIF(c.fantasy_name,''),c.name) AS nome, c.omie_instance_id, c.latitude, c.longitude
        FROM customers c
        WHERE c.is_active=true
          AND COALESCE(c.is_lead,false)=false AND COALESCE(c.is_supplier,false)=false AND COALESCE(c.virtual_service,false)=false
          AND NOT EXISTS (SELECT 1 FROM active_customers a WHERE a.is_active=true
                          AND (a.customer_id=c.id OR regexp_replace(COALESCE(a.document,''),'[^0-9]','','g')=regexp_replace(COALESCE(c.cnpj,c.cpf,''),'[^0-9]','','g')))
      ), escolha AS (
        -- nov/2026: religa UMA linha por cliente (antes religava todas as inativas do mesmo
        -- cliente/documento e a lista ficava com o cliente duplicado).
        SELECT DISTINCT ON (x.id) a2.id AS ac_id, x.id AS cid
        FROM ativos x
        JOIN active_customers a2 ON a2.is_active=false
          AND (a2.customer_id=x.id OR (x.doc<>'' AND regexp_replace(COALESCE(a2.document,''),'[^0-9]','','g')=x.doc))
        ORDER BY x.id, COALESCE(a2.customer_id=x.id, false) DESC, a2.created_at ASC
      ), religa AS (
        UPDATE active_customers a SET is_active=true, deactivated_at=NULL, updated_at=now(), match_status='matched', customer_id=e.cid
        FROM escolha e
        WHERE a.id=e.ac_id AND a.is_active=false
        RETURNING a.customer_id
      ), cria AS (
        INSERT INTO active_customers (document, document_type, fantasy_name_imported, customer_id, omie_instance_id, upload_id, match_status, is_active, latitude, longitude)
        SELECT x.doc, x.tipo, x.nome, x.id, x.omie_instance_id, 'sync-gestao', 'matched', true, x.latitude, x.longitude
        FROM ativos x
        WHERE x.doc<>'' AND NOT EXISTS (SELECT 1 FROM religa r WHERE r.customer_id=x.id)
          AND NOT EXISTS (SELECT 1 FROM active_customers a WHERE a.customer_id=x.id)
        RETURNING id
      )
      SELECT (SELECT count(*) FROM ativos)::int AS fora_da_lista, (SELECT count(*) FROM religa)::int AS religados,
             (SELECT count(*) FROM cria)::int AS criados, (SELECT count(*) FROM ativos WHERE doc='')::int AS sem_documento`);
    const row: any = ((r.rows || r) as any[])[0] || {};
    return { foraDaLista: Number(row.fora_da_lista || 0), religados: Number(row.religados || 0), criados: Number(row.criados || 0), semDocumento: Number(row.sem_documento || 0), ponteirosMortos };
  }

  async generateNextVisitsForActiveCustomers(): Promise<{ processed: number; generated: number; errors: number; corrected?: number }> {
    // 🗓️ MOTOR ÚNICO (24/out/2026): a geração da meia-noite usava um cálculo próprio (intervalo
    // de 7/14/30 dias a partir de hoje) que IGNORAVA a Semana de Atendimento do cadastro, a âncora
    // de Brasília e os feriados — e reescrevia toda noite a agenda feita pela regra certa. Ex.: Santa
    // Ceia (quinzenal, 2ª e 4ª semana) caiu em 10/09 e 08/10 e perdeu 17/09 e 15/10. Agora cada
    // cliente ativo é regenerado por regenerateCustomerAgenda — o mesmo cálculo do botão
    // "Regenerar", que preserva HOJE e o passado, respeita semana do mês, data de início do
    // fornecimento, BSB, visita presencial mensal e reaplica os deslocamentos de feriado.
    try {
      const activeCustomersList = await db
        .select({ customerId: activeCustomers.customerId })
        .from(activeCustomers)
        .where(eq(activeCustomers.isActive, true));
      const ids = Array.from(new Set(activeCustomersList.map((r) => r.customerId).filter(Boolean) as string[]));
      console.log(`📅 [VISIT-SCHEDULER] Regenerando agenda de ${ids.length} clientes ativos (motor regenerateCustomerAgenda)`);
      const { regenerateCustomerAgenda } = await import('./visitScheduleService');
      let processed = 0, generated = 0, errors = 0;
      for (const id of ids) {
        try {
          processed++;
          const n = await regenerateCustomerAgenda(id);
          if (n > 0) generated += n;
        } catch (error: any) {
          errors++;
          console.error(`❌ [VISIT-SCHEDULER] Erro ao regenerar agenda do cliente ${id}:`, error?.message);
        }
      }
      // Rede de segurança: nenhuma pendência futura em domingo.
      try {
        await db.execute(sql`
          DELETE FROM visit_agenda
          WHERE visit_status = 'pending' AND EXTRACT(DOW FROM scheduled_date) = 0
            AND scheduled_date >= ((now() AT TIME ZONE 'America/Sao_Paulo')::date - INTERVAL '1 day')`);
      } catch { /* noop */ }
      console.log(`✅ [VISIT-SCHEDULER] Concluído: ${processed} processados, ${generated} visitas geradas, ${errors} erros`);
      return { processed, generated, errors, corrected: 0 };
    } catch (error: any) {
      console.error(`❌ [VISIT-SCHEDULER] Erro crítico:`, error.message);
      return { processed: 0, generated: 0, errors: 1 };
    }
  }
  
  async getCustomerByDocument(document: string): Promise<Customer | undefined> {
    const normalizedDoc = document.replace(/\D/g, '');
    // Try CPF first
    let [customer] = await db.select().from(customers).where(eq(customers.cpf, normalizedDoc));
    if (customer) return customer;
    
    // Try CNPJ
    [customer] = await db.select().from(customers).where(eq(customers.cnpj, normalizedDoc));
    return customer;
  }
  
  async getCustomerByPhone(phone: string): Promise<CustomerWithSeller | undefined> {
    // Casa o telefone pelos ÚLTIMOS 8 DÍGITOS (robusto a DDI 55 e ao 9º dígito) e
    // resolve o vendedor pelos dois critérios: users.id = seller_id OU omie_vendor_code = seller_id.
    const cleanPhone = (phone || '').replace(/\D/g, '');
    if (cleanPhone.length < 8) return undefined;
    const last8 = cleanPhone.slice(-8);
    const [row] = await db
      .select()
      .from(customers)
      .leftJoin(users, or(eq(users.id, customers.sellerId), eq(users.omieVendorCode, customers.sellerId)))
      .where(sql`RIGHT(REGEXP_REPLACE(${customers.phone}, '\\D', '', 'g'), 8) = ${last8}`)
      .limit(1);
    if (!row || !row.customers) return undefined;
    return { ...row.customers, seller: (row.users as any) || null } as any;
  }
  
  async isCustomerInActiveList(customerId: string): Promise<boolean> {
    const [ac] = await db
      .select()
      .from(activeCustomers)
      .where(and(
        eq(activeCustomers.customerId, customerId),
        eq(activeCustomers.isActive, true)
      ));
    return !!ac;
  }

  // ============================================================================
  // CHATGPT ATENDIMENTO AUTOMÁTICO - STORAGE
  // ============================================================================

  async getChatAiSettings(): Promise<ChatAiSettings | null> {
    const [settings] = await db.select().from(chatAiSettings).limit(1);
    return settings || null;
  }

  async upsertChatAiSettings(data: InsertChatAiSettings): Promise<ChatAiSettings> {
    const existing = await this.getChatAiSettings();
    
    if (existing) {
      const [updated] = await db
        .update(chatAiSettings)
        .set({ ...data, updatedAt: agora() })
        .where(eq(chatAiSettings.id, existing.id))
        .returning();
      return updated;
    } else {
      const [created] = await db
        .insert(chatAiSettings)
        .values(data)
        .returning();
      return created;
    }
  }

  async updateChatAiSettings(settings: Partial<InsertChatAiSettings>): Promise<ChatAiSettings> {
    const existing = await this.getChatAiSettings();
    
    if (existing) {
      const [updated] = await db
        .update(chatAiSettings)
        .set({ ...settings, updatedAt: agora() })
        .where(eq(chatAiSettings.id, existing.id))
        .returning();
      return updated;
    } else {
      // Se não existir, criar com os dados fornecidos
      const [created] = await db
        .insert(chatAiSettings)
        .values(settings as InsertChatAiSettings)
        .returning();
      return created;
    }
  }

  async createChatAiLog(logData: InsertChatAiLog): Promise<ChatAiLog> {
    const [log] = await db
      .insert(chatAiLogs)
      .values(logData)
      .returning();
    return log;
  }

  async getChatAiLogs(conversationId?: string, limit: number = 50): Promise<ChatAiLog[]> {
    if (conversationId) {
      return await db
        .select()
        .from(chatAiLogs)
        .where(eq(chatAiLogs.conversationId, conversationId))
        .orderBy(desc(chatAiLogs.createdAt))
        .limit(limit);
    }
    return await db
      .select()
      .from(chatAiLogs)
      .orderBy(desc(chatAiLogs.createdAt))
      .limit(limit);
  }

  async getConversationsAwaitingResponse(timeoutMinutes: number): Promise<ChatConversation[]> {
    // ⏰ last_message_time guarda o INSTANTE em UTC (Fase 3 do fuso). Ver shared/tempo.ts.
    const cutoffTime = new Date(agora().getTime() - timeoutMinutes * 60 * 1000);
    
    const conversations = await db
      .select()
      .from(chatConversations)
      .where(
        and(
          sql`${chatConversations.status} IN ('new', 'assigned', 'in-progress')`,
          sql`${chatConversations.lastMessageTime} < ${cutoffTime}`
        )
      );
    
    return conversations;
  }

  async getLastHumanResponseTime(conversationId: string): Promise<Date | null> {
    const messages = await db
      .select()
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.conversationId, conversationId),
          eq(chatMessages.senderType, 'agent'),
          sql`${chatMessages.senderId} != 'system'`,
          sql`${chatMessages.senderId} != 'bot'`
        )
      )
      .orderBy(desc(chatMessages.createdAt))
      .limit(1);
    
    return messages[0]?.createdAt || null;
  }

  async getLastBotResponseTime(conversationId: string): Promise<Date | null> {
    const messages = await db
      .select()
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.conversationId, conversationId),
          sql`${chatMessages.senderId} = 'bot'`
        )
      )
      .orderBy(desc(chatMessages.createdAt))
      .limit(1);
    
    return messages[0]?.createdAt || null;
  }

  async getPhoneMappingBySource(sourcePhone: string): Promise<{ canonicalPhone: string; alternativePhone: string } | undefined> {
    // Normalizar o telefone de origem
    const cleanPhone = sourcePhone.replace(/\D/g, '');
    console.log(`🔍 [getPhoneMappingBySource] Buscando mapeamento para: ${cleanPhone}`);
    
    try {
      // Buscar mapeamento onde o telefone alternativo corresponde EXATAMENTE
      // (sem LIKE para evitar falsos positivos)
      const [mapping] = await db.select()
        .from(phoneNumberMappings)
        .where(
          and(
            eq(phoneNumberMappings.isActive, true),
            or(
              eq(phoneNumberMappings.alternativePhone, cleanPhone),
              eq(phoneNumberMappings.alternativePhone, `55${cleanPhone}`)
            )
          )
        )
        .limit(1);
      
      if (mapping) {
        console.log(`✅ [getPhoneMappingBySource] Mapeamento encontrado: ${cleanPhone} -> ${mapping.canonicalPhone}`);
        return { 
          canonicalPhone: mapping.canonicalPhone, 
          alternativePhone: mapping.alternativePhone 
        };
      }
      
      console.log(`❌ [getPhoneMappingBySource] Nenhum mapeamento encontrado para: ${cleanPhone}`);
      return undefined;
    } catch (err) {
      console.error(`⚠️ [getPhoneMappingBySource] Erro ao buscar mapeamento:`, err);
      return undefined;
    }
  }

  // Phonebook contacts operations
  async getPhonebookContacts(filters?: { search?: string; customerId?: string }): Promise<PhonebookContact[]> {
    let query = db.select().from(phonebookContacts);
    
    const conditions: any[] = [];
    
    if (filters?.search) {
      const searchPattern = `%${filters.search}%`;
      conditions.push(
        or(
          like(phonebookContacts.name, searchPattern),
          like(phonebookContacts.phone, searchPattern)
        )
      );
    }
    
    if (filters?.customerId) {
      conditions.push(eq(phonebookContacts.customerId, filters.customerId));
    }
    
    if (conditions.length > 0) {
      query = query.where(and(...conditions)) as any;
    }
    
    return await (query.orderBy(asc(phonebookContacts.name)) as any);
  }

  async getPhonebookContact(id: string): Promise<PhonebookContact | undefined> {
    const [contact] = await db.select().from(phonebookContacts).where(eq(phonebookContacts.id, id));
    return contact;
  }

  async getPhonebookContactByPhone(phone: string): Promise<PhonebookContact | undefined> {
    const cleanPhone = phone.replace(/\D/g, '');
    // 1) match exato por substring (comportamento original)
    const [contact] = await db.select().from(phonebookContacts)
      .where(like(phonebookContacts.phone, `%${cleanPhone}%`));
    if (contact) return contact;
    // 2) fallback FLEXIVEL: casa por DDD + ultimos 8 digitos, ignorando o 9o digito (com/sem).
    //    So retorna se houver UM UNICO contato com esse DDD+8 (evita casar DDD/pessoa errada).
    const local = cleanPhone.startsWith('55') ? cleanPhone.slice(2) : cleanPhone; // DD + [9] + 8
    if (local.length >= 10) {
      const dd = local.slice(0, 2);
      const last8 = local.slice(-8);
      const cands = await db.select().from(phonebookContacts)
        .where(like(phonebookContacts.phone, `%${last8}`));
      const matches = (cands || []).filter((c: any) => {
        const cl = String(c.phone || '').replace(/\D/g, '');
        const loc = cl.startsWith('55') ? cl.slice(2) : cl;
        return loc.length >= 10 && loc.slice(0, 2) === dd && loc.slice(-8) === last8;
      });
      if (matches.length === 1) return matches[0];
    }
    return undefined;
  }

  async createPhonebookContact(contact: InsertPhonebookContact): Promise<PhonebookContact> {
    const [newContact] = await db.insert(phonebookContacts).values(contact).returning();
    return newContact;
  }

  async updatePhonebookContact(id: string, contact: Partial<InsertPhonebookContact>): Promise<PhonebookContact> {
    const [updated] = await db
      .update(phonebookContacts)
      .set({ ...contact, updatedAt: agora() })
      .where(eq(phonebookContacts.id, id))
      .returning();
    return updated;
  }

  async deletePhonebookContact(id: string): Promise<void> {
    await db.delete(phonebookContacts).where(eq(phonebookContacts.id, id));
  }

  async upsertPhonebookContactByPhone(contact: InsertPhonebookContact): Promise<PhonebookContact> {
    const cleanPhone = contact.phone.replace(/\D/g, '');
    const existing = await this.getPhonebookContactByPhone(cleanPhone);
    
    if (existing) {
      // Atualiza o nome; preserva vínculo do cliente e observações quando o
      // payload não os traz (ex.: edição só do nome pelo modal da agenda).
      return await this.updatePhonebookContact(existing.id, {
        name: contact.name,
        customerId: contact.customerId ?? existing.customerId,
        notes: contact.notes ?? existing.notes,
      });
    } else {
      return await this.createPhonebookContact(contact);
    }
  }

  async syncActiveCustomersToPhonebook(): Promise<{ synced: number; errors: number }> {
    const activeCustomers = await db.select().from(customers).where(eq(customers.isActive, true));
    let synced = 0;
    let errors = 0;

    for (const customer of activeCustomers) {
      try {
        if (!customer.phone) continue;
        
        const cleanPhone = customer.phone.replace(/\D/g, '');
        const normalizedPhone = cleanPhone.startsWith('55') ? cleanPhone : `55${cleanPhone}`;
        const displayName = customer.fantasyName || customer.name;
        
        await this.upsertPhonebookContactByPhone({
          name: displayName,
          phone: normalizedPhone,
          customerId: customer.id,
          notes: `Cliente ativo - ${customer.customerType === 'pj' ? 'PJ' : 'PF'}`,
        });
        synced++;
      } catch (err) {
        console.error(`[SYNC-PHONEBOOK] Erro ao sincronizar cliente ${customer.id}:`, err);
        errors++;
      }
    }

    console.log(`✅ [SYNC-PHONEBOOK] Sincronizados ${synced} clientes para agenda (${errors} erros)`);
    return { synced, errors };
  }

  // Virtual Attendance Stats operations
  async logVirtualAttendance(conversationId: string, agentId: string, serviceDate: Date): Promise<void> {
    // serviceDate e um INSTANTE (quando o atendimento aconteceu); virtual_attendance_stats
    // .service_date e uma coluna `date`. O dia tem de sair no fuso do Brasil: com
    // toISOString() saia o dia UTC e todo atendimento apos as 21:00 BRT era contado no dia
    // seguinte — com onConflictDoNothing mascarando o erro. Ver shared/tempo.ts.
    const formattedDate = diaBR(serviceDate);
    
    try {
      await db.insert(virtualAttendanceStats).values({
        conversationId,
        agentId,
        serviceDate: formattedDate,
      }).onConflictDoNothing();
    } catch (error) {
      console.error('[STORAGE] Error logging virtual attendance:', error);
    }
  }
  
  async getVirtualAttendanceSummary(filters: { startDate: Date; endDate: Date; agentId?: string }): Promise<Array<{
    agentId: string;
    agentName: string;
    serviceDate: string;
    conversationCount: number;
  }>> {
    const startDateStr = filters.startDate.toISOString().split('T')[0];
    const endDateStr = filters.endDate.toISOString().split('T')[0];
    
    const conditions = [
      gte(virtualAttendanceStats.serviceDate, startDateStr),
      lte(virtualAttendanceStats.serviceDate, endDateStr),
    ];
    
    if (filters.agentId) {
      conditions.push(eq(virtualAttendanceStats.agentId, filters.agentId));
    }
    
    const results = await db
      .select({
        agentId: virtualAttendanceStats.agentId,
        serviceDate: virtualAttendanceStats.serviceDate,
        conversationCount: sql<number>`count(*)::int`,
      })
      .from(virtualAttendanceStats)
      .where(and(...conditions))
      .groupBy(virtualAttendanceStats.agentId, virtualAttendanceStats.serviceDate)
      .orderBy(desc(virtualAttendanceStats.serviceDate), asc(virtualAttendanceStats.agentId));
    
    // Get agent names
    const agentIds = [...new Set(results.map(r => r.agentId))];
    const agents = agentIds.length > 0 
      ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, agentIds))
      : [];
    
    const agentNameMap = new Map(agents.map(a => [a.id, a.name]));
    
    return results.map(r => ({
      agentId: r.agentId,
      agentName: agentNameMap.get(r.agentId) || 'Desconhecido',
      serviceDate: r.serviceDate,
      conversationCount: r.conversationCount,
    }));
  }

  // Omie Instances operations (multi-tenant)
  async getOmieInstances(): Promise<OmieInstance[]> {
    return await db.select().from(omieInstances).orderBy(omieInstances.name);
  }

  async getOmieInstance(id: string): Promise<OmieInstance | undefined> {
    const [instance] = await db.select().from(omieInstances).where(eq(omieInstances.id, id));
    return instance;
  }

  async getOmieInstanceByName(name: string): Promise<OmieInstance | undefined> {
    const [instance] = await db.select().from(omieInstances).where(eq(omieInstances.name, name));
    return instance;
  }

  async getDefaultOmieInstance(): Promise<OmieInstance | undefined> {
    const [instance] = await db.select().from(omieInstances).where(eq(omieInstances.isDefault, true));
    return instance;
  }

  async createOmieInstance(data: InsertOmieInstance): Promise<OmieInstance> {
    const [instance] = await db.insert(omieInstances).values(data).returning();
    return instance;
  }

  async updateOmieInstance(id: string, data: Partial<InsertOmieInstance>): Promise<OmieInstance> {
    const [instance] = await db
      .update(omieInstances)
      .set({ ...data, updatedAt: agora() })
      .where(eq(omieInstances.id, id))
      .returning();
    return instance;
  }

  async deleteOmieInstance(id: string): Promise<void> {
    await db.delete(omieInstances).where(eq(omieInstances.id, id));
  }

  async setDefaultOmieInstance(id: string): Promise<OmieInstance> {
    // Remove default flag from all instances
    await db.update(omieInstances).set({ isDefault: false });
    // Set the new default
    const [instance] = await db
      .update(omieInstances)
      .set({ isDefault: true, updatedAt: agora() })
      .where(eq(omieInstances.id, id))
      .returning();
    return instance;
  }

  // ============================================================================
  // FISCAL SCENARIOS
  // ============================================================================

  async getFiscalScenarios(): Promise<FiscalScenario[]> {
    return db.select().from(fiscalScenarios).orderBy(asc(fiscalScenarios.name));
  }

  async getFiscalScenario(id: string): Promise<FiscalScenario | undefined> {
    const [scenario] = await db.select().from(fiscalScenarios).where(eq(fiscalScenarios.id, id));
    return scenario;
  }

  async createFiscalScenario(data: InsertFiscalScenario): Promise<FiscalScenario> {
    const [scenario] = await db.insert(fiscalScenarios).values(data).returning();
    return scenario;
  }

  async updateFiscalScenario(id: string, data: Partial<InsertFiscalScenario>): Promise<FiscalScenario> {
    const [scenario] = await db.update(fiscalScenarios)
      .set({ ...data, updatedAt: agora() })
      .where(eq(fiscalScenarios.id, id))
      .returning();
    return scenario;
  }

  async deleteFiscalScenario(id: string): Promise<void> {
    await db.delete(fiscalScenarios).where(eq(fiscalScenarios.id, id));
  }

  // ============================================================================
  // DIGITAL CERTIFICATES
  // ============================================================================

  async getDigitalCertificates(): Promise<DigitalCertificate[]> {
    return db.select().from(digitalCertificates).orderBy(desc(digitalCertificates.createdAt));
  }

  async getDigitalCertificate(id: string): Promise<DigitalCertificate | undefined> {
    const [cert] = await db.select().from(digitalCertificates).where(eq(digitalCertificates.id, id));
    return cert;
  }

  async createDigitalCertificate(data: InsertDigitalCertificate): Promise<DigitalCertificate> {
    const [cert] = await db.insert(digitalCertificates).values(data).returning();
    return cert;
  }

  async updateDigitalCertificate(id: string, data: Partial<InsertDigitalCertificate>): Promise<DigitalCertificate> {
    const [cert] = await db.update(digitalCertificates)
      .set({ ...data, updatedAt: agora() })
      .where(eq(digitalCertificates.id, id))
      .returning();
    return cert;
  }

  async deleteDigitalCertificate(id: string): Promise<void> {
    await db.delete(digitalCertificates).where(eq(digitalCertificates.id, id));
  }

  // ============================================================================
  // FISCAL INVOICES
  // ============================================================================

  async getFiscalInvoices(filters?: { status?: string; customerId?: string; environment?: string; search?: string }): Promise<FiscalInvoice[]> {
    const conditions = [];
    if (filters?.status) conditions.push(eq(fiscalInvoices.status, filters.status));
    if (filters?.customerId) conditions.push(eq(fiscalInvoices.customerId, filters.customerId));
    if (filters?.environment) conditions.push(eq(fiscalInvoices.environment, filters.environment));

    // BUSCA textual (cliente / numero da NF / documento): consulta a tabela INTEIRA, nao
    // apenas as 1000 mais recentes. Sem isso, notas ANTIGAS ficavam invisiveis na busca —
    // ex.: a NF-105021 (mais antiga que as 1000 recentes) nao aparecia ao buscar "vipi".
    const q = String(filters?.search || '').trim();
    if (q) {
      const digits = q.replace(/\D/g, '');
      const ors: any[] = [ sql`lower(coalesce(${fiscalInvoices.customerName}, '')) LIKE ${'%' + q.toLowerCase() + '%'}` ];
      if (digits) {
        ors.push(sql`regexp_replace(coalesce(${fiscalInvoices.customerCnpjCpf}, ''), '[^0-9]', '', 'g') LIKE ${'%' + digits + '%'}`);
        if (digits.length <= 9) ors.push(sql`${fiscalInvoices.invoiceNumber} = ${Number(digits)}`);
      }
      conditions.push(or(...ors));
    }

    // PERFORMANCE (21/jul): a LISTAGEM nao seleciona os XMLs (xml_envio/retorno/autorizacao).
    // Sao 3 colunas text grandes; com ~60k notas o SELECT * gerava payload de centenas de MB,
    // travando a tela e estourando a cota do service worker. O XML e buscado sob demanda por
    // nota (GET /api/fiscal-invoices/:id/xml).
    const { xmlEnvio, xmlRetorno, xmlAutorizacao, ...listCols } = getTableColumns(fiscalInvoices);
    // Com busca ativa o resultado ja e restrito pelo filtro -> teto de 500; sem busca,
    // mantem as 1000 mais recentes (visao padrao rapida).
    const lim = q ? 500 : 1000;

    if (conditions.length > 0) {
      return db.select(listCols).from(fiscalInvoices)
        .where(and(...conditions))
        .orderBy(desc(fiscalInvoices.createdAt)).limit(lim) as any;
    }
    return db.select(listCols).from(fiscalInvoices).orderBy(desc(fiscalInvoices.createdAt)).limit(lim) as any;
  }

  async getFiscalInvoice(id: string): Promise<FiscalInvoice | undefined> {
    const [invoice] = await db.select().from(fiscalInvoices).where(eq(fiscalInvoices.id, id));
    if (!invoice) return invoice;
    // MODELO DO DOCUMENTO (55 = NF-e, 65 = NFC-e) lido por SQL cru, DE PROPOSITO.
    // A coluna nasce por ensure no boot (server/ensure-nfce.ts) e NAO esta
    // declarada no schema Drizzle: se estivesse e o ALTER falhasse, o SELECT
    // acima passaria a estourar e derrubaria a emissao de NF-e que ja funciona.
    // Aqui, banco sem a coluna simplesmente cai no default '55' — o
    // comportamento de antes da NFC-e existir.
    try {
      const r: any = await db.execute(sql`SELECT invoice_model FROM fiscal_invoices WHERE id = ${id} LIMIT 1`);
      const m = ((r.rows || r) as any[])[0]?.invoice_model;
      (invoice as any).invoiceModel = m ? String(m) : '55';
    } catch {
      (invoice as any).invoiceModel = '55';
    }
    return invoice;
  }

  async getNextInvoiceNumber(series: string = '1', issuerCnpj?: string): Promise<number> {
    // Numeracao de NF-e por CNPJ EMITENTE + serie: cada CNPJ tem sequencia SEFAZ propria.
    // Base = notas de PRODUCAO desse CNPJ (ignora rascunhos/homologacao). Normaliza o CNPJ (so digitos),
    // pois ele e gravado em 2 formatos (com mascara e so digitos).
    if (issuerCnpj && issuerCnpj.replace(/\D/g, '').length >= 11) {
      const digits = issuerCnpj.replace(/\D/g, '');
      const prod: any = await db.execute(sql`
        SELECT COALESCE(MAX(invoice_number), 0) AS max_num
        FROM fiscal_invoices
        WHERE series = ${series}
          AND environment = 'producao'
          AND regexp_replace(COALESCE(issuer_cnpj, ''), '[^0-9]', '', 'g') = ${digits}`);
      let maxNum = Number(prod?.rows?.[0]?.max_num || 0);
      if (!maxNum) {
        const anyEnv: any = await db.execute(sql`
          SELECT COALESCE(MAX(invoice_number), 0) AS max_num
          FROM fiscal_invoices
          WHERE series = ${series}
            AND regexp_replace(COALESCE(issuer_cnpj, ''), '[^0-9]', '', 'g') = ${digits}`);
        maxNum = Number(anyEnv?.rows?.[0]?.max_num || 0);
      }
      return maxNum + 1;
    }
    // Fallback legado (sem CNPJ): numera por serie (comportamento antigo).
    const result = await db.select({ maxNum: sql<number>`COALESCE(MAX(invoice_number), 0)` })
      .from(fiscalInvoices)
      .where(eq(fiscalInvoices.series, series));
    return (result[0]?.maxNum || 0) + 1;
  }

  async createFiscalInvoice(data: InsertFiscalInvoice): Promise<FiscalInvoice> {
    const [invoice] = await db.insert(fiscalInvoices).values(data).returning();
    return invoice;
  }

  // Cria a NF-e ALOCANDO o número de forma ATÔMICA por (CNPJ emitente, série).
  // A alocação (MAX+1) e o INSERT ocorrem na MESMA transação sob pg_advisory_xact_lock,
  // de modo que duas criações concorrentes NUNCA recebem o mesmo número (evita a
  // rejeição 539 - Duplicidade que gerava notas com número/chave duplicados).
  async createFiscalInvoiceAtomic(data: InsertFiscalInvoice, series: string = '1', issuerCnpj?: string): Promise<FiscalInvoice> {
    const digits = String(issuerCnpj || '').replace(/\D/g, '');
    return await db.transaction(async (tx) => {
      // Trava por (CNPJ, série) — serializa alocações concorrentes até o COMMIT (que já inclui o INSERT).
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'nfe:' + digits + ':' + series}))`);
      let nextNumber: number;
      if (digits.length >= 11) {
        const prod: any = await tx.execute(sql`
          SELECT COALESCE(MAX(invoice_number), 0) AS max_num
          FROM fiscal_invoices
          WHERE series = ${series}
            AND environment = 'producao'
            AND regexp_replace(COALESCE(issuer_cnpj, ''), '[^0-9]', '', 'g') = ${digits}`);
        let maxNum = Number(prod?.rows?.[0]?.max_num || 0);
        if (!maxNum) {
          const anyEnv: any = await tx.execute(sql`
            SELECT COALESCE(MAX(invoice_number), 0) AS max_num
            FROM fiscal_invoices
            WHERE series = ${series}
              AND regexp_replace(COALESCE(issuer_cnpj, ''), '[^0-9]', '', 'g') = ${digits}`);
          maxNum = Number(anyEnv?.rows?.[0]?.max_num || 0);
        }
        nextNumber = maxNum + 1;

        // NUMERACAO SEM SALTOS (out/2026): se ja existe nota de PRODUCAO desta MESMA origem
        // (mesmo pedido, ou mesma devolucao da mesma NF original) parada em rascunho/rejeitada,
        // NAO aloca numero novo — a nota existente deve ser corrigida e retransmitida. Cada
        // tentativa que criava nota nova deixava o numero anterior como buraco (ex.: BSB
        // 104520-104522 e 104544, a mesma devolucao 4 vezes). Roda sob o advisory lock do
        // CNPJ/serie, entao tambem barra o duplo clique (REI DO PAO 104478/104479, 2 s).
        // Fica de fora a nota que colidiu com numero ja usado (539): essa nao tem conserto.
        const env = String((data as any).environment || '');
        const fin = String((data as any).finNFe || '1');
        const ref = String((data as any).referencedAccessKey || '');
        const card = String((data as any).salesCardId || '');
        // Devolução de COMPRA (operationType 'devolucao_compra') fica fora: pode haver
        // devoluções parciais legítimas da mesma NF do fornecedor em paralelo.
        const opTipo = String((data as any).operationType || '');
        const devVenda = fin === '4' && !!ref && opTipo !== 'devolucao_compra';
        if (env === 'producao' && (devVenda || (fin !== '4' && card))) {
          const pend: any = await tx.execute(sql`
            SELECT f.id, f.invoice_number, f.status
              FROM fiscal_invoices f
             WHERE f.environment = 'producao'
               AND f.invoice_number IS NOT NULL
               AND f.status IN ('draft', 'rejected')
               AND f.series = ${series}
               AND regexp_replace(COALESCE(f.issuer_cnpj, ''), '[^0-9]', '', 'g') = ${digits}
               AND (CASE WHEN ${fin} = '4' AND ${ref} <> ''
                         THEN f.fin_nfe = '4' AND f.referenced_access_key = ${ref}
                         ELSE f.sales_card_id = ${card} AND COALESCE(f.fin_nfe, '1') = ${fin}
                              AND COALESCE(f.referenced_access_key, '') = '' END)
               AND NOT EXISTS (SELECT 1 FROM fiscal_invoice_events e
                                WHERE e.invoice_id = f.id
                                  AND (e.event_type IN ('rejeicao_539', 'rejeicao_539_colisao', 'recuperacao_539', 'descartada')
                                       OR e.error_code = '539'))
             ORDER BY f.created_at DESC
             LIMIT 1`);
          const p = (pend?.rows ?? pend ?? [])[0];
          if (p?.id) {
            throw Object.assign(
              new Error(`Já existe a NF-e nº ${p.invoice_number} (${p.status === 'draft' ? 'rascunho' : 'rejeitada'}) para esta mesma operação. Corrija o motivo da rejeição e retransmita essa nota — criar outra pularia a numeração.`),
              { code: 'NF_PENDENTE_MESMA_ORIGEM', status: 409, invoiceId: p.id, invoiceNumber: p.invoice_number },
            );
          }
        }
      } else {
        const r: any = await tx.execute(sql`SELECT COALESCE(MAX(invoice_number), 0) AS max_num FROM fiscal_invoices WHERE series = ${series}`);
        nextNumber = Number(r?.rows?.[0]?.max_num || 0) + 1;
      }
      const [invoice] = await tx.insert(fiscalInvoices).values({ ...data, invoiceNumber: nextNumber }).returning();
      return invoice;
    });
  }

  async getFiscalInvoiceByAccessKey(accessKey: string): Promise<FiscalInvoice | undefined> {
    if (!accessKey) return undefined;
    const [invoice] = await db.select().from(fiscalInvoices).where(eq(fiscalInvoices.accessKey, accessKey)).limit(1);
    return invoice;
  }

  async updateFiscalInvoice(id: string, data: Partial<InsertFiscalInvoice>): Promise<FiscalInvoice> {
    const [invoice] = await db.update(fiscalInvoices)
      .set({ ...data, updatedAt: agora() })
      .where(eq(fiscalInvoices.id, id))
      .returning();
    return invoice;
  }

  async deleteFiscalInvoice(id: string): Promise<void> {
    // NUMERACAO SEM SALTOS (out/2026): nota de PRODUCAO que ja recebeu numero nunca e
    // apagada — apagar abria um buraco na sequencia do CNPJ sem deixar rastro (11 numeros
    // da GYN sumiram assim entre jul e set/2026). Ou ela e corrigida e retransmitida, ou o
    // numero e inutilizado na SEFAZ (tela Inutilizacao de NF), que marca a nota 'inutilizada'.
    // Exceção segura: rascunho NUNCA transmitido que é o MAIOR número do CNPJ/série —
    // apagar não abre buraco (o próximo MAX+1 reaproveita o número).
    const chk: any = await db.execute(sql`
      SELECT f.invoice_number, f.environment,
             EXISTS (SELECT 1 FROM fiscal_invoices g
                      WHERE g.environment = 'producao' AND g.series = f.series AND g.id <> f.id
                        AND regexp_replace(COALESCE(g.issuer_cnpj,''),'[^0-9]','','g') = regexp_replace(COALESCE(f.issuer_cnpj,''),'[^0-9]','','g')
                        AND g.invoice_number > f.invoice_number) AS tem_maior,
             EXISTS (SELECT 1 FROM fiscal_invoice_events e WHERE e.invoice_id = f.id
                      AND e.event_type NOT IN ('criacao','created')) AS transmitida
        FROM fiscal_invoices f WHERE f.id = ${id} LIMIT 1`);
    const alvo = (chk?.rows ?? chk ?? [])[0];
    const ultimoNuncaEnviado = alvo && !alvo.tem_maior && !alvo.transmitida;
    if (alvo && alvo.invoice_number != null && String(alvo.environment || '') === 'producao' && !ultimoNuncaEnviado) {
      throw Object.assign(
        new Error(`A NF-e nº ${alvo.invoice_number} já tem número de produção e não pode ser excluída. Corrija e retransmita, ou inutilize o número em Fiscal › Inutilização de NF.`),
        { code: 'NF_NUMERADA_NAO_EXCLUI', status: 409 },
      );
    }
    await db.delete(fiscalInvoiceItems).where(eq(fiscalInvoiceItems.invoiceId, id));
    await db.delete(fiscalInvoiceEvents).where(eq(fiscalInvoiceEvents.invoiceId, id));
    await db.delete(fiscalInvoices).where(eq(fiscalInvoices.id, id));
  }

  // ============================================================================
  // FISCAL INVOICE ITEMS
  // ============================================================================

  async getFiscalInvoiceItems(invoiceId: string): Promise<FiscalInvoiceItem[]> {
    return db.select().from(fiscalInvoiceItems)
      .where(eq(fiscalInvoiceItems.invoiceId, invoiceId))
      .orderBy(asc(fiscalInvoiceItems.itemNumber));
  }

  async createFiscalInvoiceItem(data: InsertFiscalInvoiceItem): Promise<FiscalInvoiceItem> {
    const [item] = await db.insert(fiscalInvoiceItems).values(data).returning();
    return item;
  }

  async updateFiscalInvoiceItem(id: string, data: Partial<InsertFiscalInvoiceItem>): Promise<FiscalInvoiceItem> {
    const [item] = await db.update(fiscalInvoiceItems)
      .set(data)
      .where(eq(fiscalInvoiceItems.id, id))
      .returning();
    return item;
  }

  async deleteFiscalInvoiceItem(id: string): Promise<void> {
    await db.delete(fiscalInvoiceItems).where(eq(fiscalInvoiceItems.id, id));
  }

  async deleteFiscalInvoiceItems(invoiceId: string): Promise<void> {
    await db.delete(fiscalInvoiceItems).where(eq(fiscalInvoiceItems.invoiceId, invoiceId));
  }

  // ============================================================================
  // FISCAL INVOICE EVENTS
  // ============================================================================

  async getFiscalInvoiceEvents(invoiceId: string): Promise<FiscalInvoiceEvent[]> {
    return db.select().from(fiscalInvoiceEvents)
      .where(eq(fiscalInvoiceEvents.invoiceId, invoiceId))
      .orderBy(desc(fiscalInvoiceEvents.createdAt));
  }

  async createFiscalInvoiceEvent(data: InsertFiscalInvoiceEvent): Promise<FiscalInvoiceEvent> {
    const [event] = await db.insert(fiscalInvoiceEvents).values(data).returning();
    return event;
  }

  // ============================================================================
  // FISCAL BACKUPS
  // ============================================================================

  async getFiscalBackups(filters?: { backupType?: string; referenceId?: string }): Promise<FiscalBackup[]> {
    const conditions = [];
    if (filters?.backupType) conditions.push(eq(fiscalBackups.backupType, filters.backupType));
    if (filters?.referenceId) conditions.push(eq(fiscalBackups.referenceId, filters.referenceId));

    if (conditions.length > 0) {
      return db.select().from(fiscalBackups)
        .where(and(...conditions))
        .orderBy(desc(fiscalBackups.createdAt));
    }
    return db.select().from(fiscalBackups).orderBy(desc(fiscalBackups.createdAt));
  }

  async createFiscalBackup(data: InsertFiscalBackup): Promise<FiscalBackup> {
    const [backup] = await db.insert(fiscalBackups).values(data).returning();
    return backup;
  }

  // ============================================================================
  // INVENTORY LOTS
  // ============================================================================

  async getInventoryLots(filters?: { productId?: string; instanceId?: string; stockType?: string; isActive?: boolean }): Promise<InventoryLot[]> {
    const conditions = [];
    if (filters?.productId) conditions.push(eq(inventoryLots.productId, filters.productId));
    if (filters?.instanceId) conditions.push(eq(inventoryLots.instanceId, filters.instanceId));
    if (filters?.stockType) conditions.push(eq(inventoryLots.stockType, filters.stockType as any));
    if (filters?.isActive !== undefined) conditions.push(eq(inventoryLots.isActive, filters.isActive));

    if (conditions.length > 0) {
      return db.select().from(inventoryLots)
        .where(and(...conditions))
        .orderBy(asc(inventoryLots.createdAt), asc(inventoryLots.lotNumber));
    }
    return db.select().from(inventoryLots)
      .orderBy(asc(inventoryLots.createdAt), asc(inventoryLots.lotNumber));
  }

  async getInventoryLot(id: string): Promise<InventoryLot | undefined> {
    const [lot] = await db.select().from(inventoryLots).where(eq(inventoryLots.id, id));
    return lot;
  }

  async createInventoryLot(data: InsertInventoryLot): Promise<InventoryLot> {
    const [lot] = await db.insert(inventoryLots).values(data).returning();
    return lot;
  }

  async updateInventoryLot(id: string, data: Partial<InsertInventoryLot>): Promise<InventoryLot> {
    const [lot] = await db.update(inventoryLots)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(inventoryLots.id, id))
      .returning();
    return lot;
  }

  async deleteInventoryLot(id: string): Promise<void> {
    await db.delete(inventoryLots).where(eq(inventoryLots.id, id));
  }

  // ============================================================================
  // INVENTORY MOVEMENTS
  // ============================================================================

  async getInventoryMovements(filters?: { lotId?: string; productId?: string; instanceId?: string; sourceType?: string; sourceId?: string }): Promise<InventoryMovement[]> {
    const conditions = [];
    if (filters?.lotId) conditions.push(eq(inventoryMovements.lotId, filters.lotId));
    if (filters?.productId) conditions.push(eq(inventoryMovements.productId, filters.productId));
    if (filters?.instanceId) conditions.push(eq(inventoryMovements.instanceId, filters.instanceId));
    if (filters?.sourceType) conditions.push(eq(inventoryMovements.sourceType, filters.sourceType as any));
    if (filters?.sourceId) conditions.push(eq(inventoryMovements.sourceId, filters.sourceId));

    if (conditions.length > 0) {
      return db.select().from(inventoryMovements)
        .where(and(...conditions))
        .orderBy(desc(inventoryMovements.createdAt));
    }
    return db.select().from(inventoryMovements).orderBy(desc(inventoryMovements.createdAt)).limit(500);
  }

  async createInventoryMovement(data: InsertInventoryMovement): Promise<InventoryMovement> {
    const [movement] = await db.insert(inventoryMovements).values(data).returning();
    return movement;
  }

  // Billing Pipeline
  // PERF (11/out/2026): opcoes novas, todas OPCIONAIS — sem elas o comportamento e' o de
  // sempre (tabela inteira), porque varios caminhos do servidor dependem da lista completa
  // (dedup de pedido, reconcile, relatorios). A tela do pipeline passa a pedir so' os
  // ativos (`ativosApenas`) e, por estagio, uma janela de dias (`dias`, por updated_at).
  async getBillingPipelineItems(filters?: { stage?: string; ativosApenas?: boolean; dias?: number }): Promise<BillingPipeline[]> {
    const conditions = [];
    if (filters?.stage) conditions.push(eq(billingPipeline.stage, filters.stage as any));
    if (filters?.ativosApenas) conditions.push(sql`${billingPipeline.stage}::text NOT IN ('entregue', 'lixeira')`);
    if (filters?.dias && Number.isFinite(filters.dias) && filters.dias > 0) {
      conditions.push(sql`COALESCE(${billingPipeline.updatedAt}, ${billingPipeline.createdAt}) >= NOW() - (${Math.floor(filters.dias)} * INTERVAL '1 day')`);
    }
    const rows = conditions.length > 0
      ? await db.select().from(billingPipeline).where(and(...conditions)).orderBy(desc(billingPipeline.createdAt))
      : await db.select().from(billingPipeline).orderBy(desc(billingPipeline.createdAt));
    // Enriquece com o status fiscal da NF (autorizada/cancelada/rejeitada) p/ colorir o card no pipeline.
    try {
      const rowsA = rows as any[];
      // Resolve a NF de CADA item por sales_card_id → ref(notes) → número (nesta ordem de
      // especificidade). Casar só por número herdava o status da nota de OUTRA filial que
      // compartilha o mesmo número (ex.: 104147 autorizada de um CNPJ x rejeitada de outro).
      const cards = Array.from(new Set(rowsA.map(r => r.salesCardId).filter(Boolean)));
      const refs = Array.from(new Set(rowsA.map(r => r.orderNumber ? ('Pedido pipeline interno - ' + r.orderNumber) : null).filter(Boolean)));
      const nums = Array.from(new Set(rowsA.map(r => String(r.invoiceNumber || '').replace(/\D/g, '')).filter(Boolean).map(Number)));
      if (cards.length || refs.length || nums.length) {
        const conds: any[] = [];
        if (cards.length) conds.push(inArray(fiscalInvoices.salesCardId, cards as any));
        if (refs.length) conds.push(inArray(fiscalInvoices.notes, refs as any));
        if (nums.length) conds.push(inArray(fiscalInvoices.invoiceNumber, nums as any));
        const fis = await db.select({ n: fiscalInvoices.invoiceNumber, st: fiscalInvoices.status, id: fiscalInvoices.id, card: fiscalInvoices.salesCardId, notes: fiscalInvoices.notes, at: fiscalInvoices.createdAt })
          .from(fiscalInvoices).where(or(...conds));
        // Um mesmo sales_card pode ter VÁRIAS NFs (ex.: NF cancelada → card na Lixeira → o vendedor
        // lança de novo no mesmo card → item novo com o mesmo sales_card_id/orderNumber). Antes o
        // Map guardava uma NF qualquer e o pedido novo, ainda em "Pedido", herdava a NF CANCELADA do
        // pedido anterior (tag "Cancelado", card vermelho, fora do filtro "Venda" — ex.: ZOI MICRO
        // PADARIA, 29/out/2026). Agora: lista por chave e escolhe a NF que representa o pedido.
        const _lc = (v: any) => String(v || '').toLowerCase();
        const CANCEL_ST = new Set(['cancelled', 'canceled', 'cancelada', 'denied', 'inutilizada']);
        // Etapas ANTES do faturamento: NF cancelada ali é histórico de um pedido anterior, não o estado atual.
        const PRE_FAT = new Set(['bloqueado', 'agendado', 'pedido', 'a_faturar']);
        const byCard = new Map<string, any[]>();
        const byRef = new Map<string, any[]>();
        const byNum = new Map<string, any[]>();
        const _push = (m: Map<string, any[]>, k: string, f: any) => { const l = m.get(k); if (l) l.push(f); else m.set(k, [f]); };
        for (const f of fis as any[]) {
          if (f.card) _push(byCard, String(f.card), f);
          if (f.notes) _push(byRef, String(f.notes), f);
          if (f.n != null) _push(byNum, String(f.n), f);
        }
        // Prefere NF não cancelada e, entre elas, a mais recente. Antes do faturamento, ignora as canceladas.
        const _pick = (list: any[] | undefined, preFat: boolean): any => {
          if (!list || !list.length) return null;
          const cand = preFat ? list.filter((f) => !CANCEL_ST.has(_lc(f.st))) : list;
          if (!cand.length) return null;
          return [...cand].sort((a, b) =>
            ((CANCEL_ST.has(_lc(a.st)) ? 1 : 0) - (CANCEL_ST.has(_lc(b.st)) ? 1 : 0))
            || ((b.at ? new Date(b.at).getTime() : 0) - (a.at ? new Date(a.at).getTime() : 0)))[0];
        };
        const resolved: Array<{ r: any; f: any }> = [];
        const errIds: string[] = [];
        for (const r of rowsA) {
          const preFat = PRE_FAT.has(String(r.stage || ''));
          let f = (r.salesCardId && _pick(byCard.get(String(r.salesCardId)), preFat))
            || (r.orderNumber && _pick(byRef.get('Pedido pipeline interno - ' + r.orderNumber), preFat))
            || null;
          if (!f) { const k = String(r.invoiceNumber || '').replace(/\D/g, ''); if (k) f = _pick(byNum.get(k), preFat); }
          if (f) { resolved.push({ r, f }); if (['rejected', 'rejeitada', 'draft'].includes(String(f.st))) errIds.push(f.id); }
        }
        // Motivo do erro (último evento de erro) p/ NFs rejeitadas/rascunho — mostra no card + habilita re-tentar.
        const errByInvId = new Map<string, string>();
        if (errIds.length > 0) {
          try {
            const evs = await db.select({ inv: fiscalInvoiceEvents.invoiceId, msg: fiscalInvoiceEvents.errorMessage, dsc: fiscalInvoiceEvents.description })
              .from(fiscalInvoiceEvents)
              .where(and(inArray(fiscalInvoiceEvents.invoiceId, errIds as any), eq(fiscalInvoiceEvents.status, 'error')))
              .orderBy(desc(fiscalInvoiceEvents.createdAt));
            for (const e of evs as any[]) { if (e.inv && !errByInvId.has(String(e.inv))) errByInvId.set(String(e.inv), e.msg || e.dsc || ''); }
          } catch {}
        }
        for (const { r, f } of resolved) {
          r.fiscalStatus = f.st;
          if (f.id && errByInvId.has(String(f.id))) (r as any).fiscalError = errByInvId.get(String(f.id));
        }
      }
    } catch {}
    // Enriquece com ORIGEM (hotsite) e PAGAMENTO ONLINE (loja) p/ os badges "HOTSITE" e "Pago"
    // no card do pipeline. Independente do bloco de status fiscal acima (try/catch proprio p/
    // nao derrubar o restante do enriquecimento). Fonte: sales_cards.source + as tabelas de
    // pagamento da loja (hotsite_card_payments = cartao/GooglePay, hotsite_pending_pix = PIX).
    try {
      const rowsB = rows as any[];
      const cardIds2 = Array.from(new Set(rowsB.map(r => r.salesCardId).filter(Boolean)));
      if (cardIds2.length) {
        try {
          const scs = await db.select({ id: salesCards.id, source: salesCards.source })
            .from(salesCards).where(inArray(salesCards.id, cardIds2 as any));
          const srcById = new Map<string, string>();
          for (const s of scs as any[]) srcById.set(String(s.id), String(s.source || ''));
          for (const r of rowsB) { const s = srcById.get(String(r.salesCardId)); if (s) (r as any).source = s; }
        } catch {}
        // IN (...) via sql.join: o drizzle EXPANDE ${array} em ($1,$2,...), entao
        // ANY(${array}::text[]) vira ANY(($1,$2)::text[]) (SQL invalido, lanca e o
        // try/catch engolia -> paidOnline nunca marcava). sql.join gera IN ($1,$2,...) valido.
        const cardIdList = sql.join(cardIds2.map((c: any) => sql`${c}`), sql`, `);
        const paidSet = new Set<string>();
        try {
          const pc: any = await db.execute(sql`SELECT DISTINCT order_id FROM hotsite_card_payments WHERE status = 'paid' AND order_id IN (${cardIdList})`);
          for (const x of (pc.rows || pc) as any[]) if (x.order_id) paidSet.add(String(x.order_id));
        } catch {}
        try {
          const pp: any = await db.execute(sql`SELECT DISTINCT order_id FROM hotsite_pending_pix WHERE status = 'paid' AND order_id IN (${cardIdList})`);
          for (const x of (pp.rows || pp) as any[]) if (x.order_id) paidSet.add(String(x.order_id));
        } catch {}
        for (const r of rowsB) if (paidSet.has(String(r.salesCardId))) (r as any).paidOnline = true;
      }
    } catch {}
    // Enriquece cards EM ROTA com o ENTREGADOR e a DATA PROGRAMADA da rota.
    // Fonte: delivery_route_stops.billing_id = id do card do pipeline (e' assim que o
    // POST /api/delivery-routes/save vincula as paradas) -> delivery_routes (driver_name,
    // route_date). Pega a parada mais recente por card e ignora rotas canceladas.
    try {
      const rowsC = rows as any[];
      const emRotaIds = rowsC
        .filter(r => ['em_rota', 'em_rota_bsb'].includes(String(r.stage || '')))
        .map(r => String(r.id));
      if (emRotaIds.length) {
        const idList = sql.join(emRotaIds.map((i: string) => sql`${i}`), sql`, `);
        const q: any = await db.execute(sql`
          SELECT DISTINCT ON (s.billing_id)
                 s.billing_id AS bid, r.driver_name AS driver, r.route_date::text AS rdate
          FROM delivery_route_stops s
          JOIN delivery_routes r ON r.id = s.route_id
          WHERE s.billing_id IN (${idList})
            AND COALESCE(r.status, '') NOT IN ('cancelled', 'cancelada')
          ORDER BY s.billing_id, s.created_at DESC NULLS LAST`);
        const byBid = new Map<string, any>();
        for (const x of (q.rows || q) as any[]) if (x.bid) byBid.set(String(x.bid), x);
        for (const r of rowsC) {
          const info = byBid.get(String(r.id));
          if (info) {
            (r as any).deliveryDriverName = info.driver || null;
            (r as any).deliveryRouteDate = info.rdate || null;
          }
        }
      }
      // Cards ainda em "Aguardando Rota" que já estão num RASCUNHO de rota
      // (salva sem enviar): mostra entregador/data com a marca "rascunho".
      const aguardandoIds = rowsC
        .filter(r => ['aguardando_rota', 'aguardando_rota_bsb', 'anapolis', 'impresso'].includes(String(r.stage || '')))
        .map(r => String(r.id));
      if (aguardandoIds.length) {
        const idList = sql.join(aguardandoIds.map((i: string) => sql`${i}`), sql`, `);
        const q: any = await db.execute(sql`
          SELECT DISTINCT ON (s.billing_id)
                 s.billing_id AS bid, r.driver_name AS driver, r.route_date::text AS rdate
          FROM delivery_route_stops s
          JOIN delivery_routes r ON r.id = s.route_id
          WHERE s.billing_id IN (${idList})
            AND r.status IN ('rota salva', 'pending', 'planejada')
          ORDER BY s.billing_id, s.created_at DESC NULLS LAST`);
        for (const x of (q.rows || q) as any[]) {
          const r = rowsC.find(y => String(y.id) === String(x.bid));
          if (!r) continue;
          (r as any).deliveryDriverName = x.driver || null;
          (r as any).deliveryRouteDate = x.rdate || null;
          (r as any).deliveryRouteRascunho = true;
        }
      }
    } catch {}
    // Enriquece com o COMPROVANTE DE ENTREGA (fotos do canhoto assinado que o motorista tira
    // ao concluir a parada): delivery_route_stops.photos da parada mais recente COM foto do
    // card (billing_id = id do card). Usado pela coluna "Comprovante" do Fluxo de Entregas.
    try {
      const rowsD = rows as any[];
      const ids = rowsD
        .filter(r => ['em_rota', 'em_rota_bsb', 'entregue', 'devolvido', 'devolvida'].includes(String(r.stage || '')))
        .map(r => String(r.id));
      if (ids.length) {
        const idList = sql.join(ids.map((i: string) => sql`${i}`), sql`, `);
        const q: any = await db.execute(sql`
          SELECT DISTINCT ON (s.billing_id)
                 s.billing_id AS bid, s.photos AS photos, s.status AS st,
                 COALESCE(s.completed_at, s.check_out_time)::text AS quando
          FROM delivery_route_stops s
          WHERE s.billing_id IN (${idList})
            AND jsonb_array_length(COALESCE(s.photos, '[]'::jsonb)) > 0
          ORDER BY s.billing_id, s.updated_at DESC NULLS LAST, s.created_at DESC NULLS LAST`);
        const byBid = new Map<string, any>();
        for (const x of (q.rows || q) as any[]) if (x.bid) byBid.set(String(x.bid), x);
        for (const r of rowsD) {
          const x = byBid.get(String(r.id));
          if (!x) continue;
          const fotos = Array.isArray(x.photos) ? x.photos : (() => { try { return JSON.parse(x.photos || '[]'); } catch { return []; } })();
          (r as any).deliveryPhotos = fotos.filter((f: any) => typeof f === 'string' && f);
          (r as any).deliveryStopStatus = x.st || null;
          (r as any).deliveryCompletedAt = x.quando || null;
        }
      }
    } catch (e: any) {
      console.warn('[pipeline] comprovante de entrega:', e?.message);
    }
    // Enriquece com os dados de LOCALIZACAO do cadastro do cliente (usado pelo modulo
    // "Fluxo de Entregas": coluna Coordenadas "latitude, longitude" + endereco/cidade).
    // Fonte unica: customers.latitude/longitude (a mesma do Mapa de Clientes e da
    // roteirizacao). Casa por customerId e, como reforco, por CNPJ/CPF (cobre itens com
    // customerId sintetico do tipo 'omie-client-...'). Bloco try/catch proprio: se falhar,
    // o pipeline continua respondendo sem as colunas novas.
    try {
      const rowsD = rows as any[];
      const custIds = Array.from(new Set(rowsD.map(r => r.customerId).filter(Boolean).map(String)));
      const docs = Array.from(new Set(rowsD.map(r => String(r.customerDocument || '').replace(/\D/g, '')).filter(Boolean)));
      if (custIds.length || docs.length) {
        const conds: any[] = [];
        if (custIds.length) conds.push(inArray(customers.id, custIds as any));
        if (docs.length) { conds.push(inArray(customers.cnpj, docs as any)); conds.push(inArray(customers.cpf, docs as any)); }
        const cs = await db.select({
          id: customers.id, cnpj: customers.cnpj, cpf: customers.cpf,
          lat: customers.latitude, lng: customers.longitude,
          addr: customers.address, city: customers.city, neigh: customers.neighborhood,
          uf: customers.state, zip: customers.zipCode, phone: customers.phone,
          // PERF (11/out/2026): nome fantasia / razao social / vendedor da carteira vem daqui
          // para a tela do pipeline nao precisar baixar o cadastro inteiro (/api/customers, 2,4 MB).
          fantasy: customers.fantasyName, razao: customers.name, sellerId: customers.sellerId,
        }).from(customers).where(or(...conds));
        const byId = new Map<string, any>();
        const byDoc = new Map<string, any>();
        for (const c of cs as any[]) {
          if (c.id) byId.set(String(c.id), c);
          const d = String(c.cnpj || c.cpf || '').replace(/\D/g, '');
          if (d && !byDoc.has(d)) byDoc.set(d, c);
        }
        for (const r of rowsD) {
          let c = byId.get(String(r.customerId)) || null;
          if (!c) { const d = String(r.customerDocument || '').replace(/\D/g, ''); if (d) c = byDoc.get(d) || null; }
          if (!c) continue;
          const lat = c.lat == null || c.lat === '' ? null : Number(c.lat);
          const lng = c.lng == null || c.lng === '' ? null : Number(c.lng);
          (r as any).customerLatitude = Number.isFinite(lat as any) ? lat : null;
          (r as any).customerLongitude = Number.isFinite(lng as any) ? lng : null;
          (r as any).customerAddress = c.addr || null;
          (r as any).customerCity = c.city || null;
          (r as any).customerNeighborhood = c.neigh || null;
          (r as any).customerState = c.uf || null;
          (r as any).customerZipCode = c.zip || null;
          (r as any).customerPhone = c.phone || null;
          (r as any).customerFantasyName = c.fantasy || null;
          (r as any).customerRazaoSocial = c.razao || null;
          (r as any).customerSellerId = c.sellerId || null;
          // FIX 08/set/2026 — documento congelado na criacao do pedido. Se nasceu vazio
          // (cadastro sem CNPJ na epoca), cai no cadastro atual em vez de mostrar "-".
          if (!String((r as any).customerDocument || '').trim()) {
            (r as any).customerDocument = c.cnpj || c.cpf || null;
          }
        }
      }
    } catch {}

    // ── REDE: pedido de um LOCAL DE ENTREGA ───────────────────────────────────
    // O card precisa avisar, ANTES de faturar, que a nota deste pedido nao sai no
    // CNPJ do cliente e sim no do destinatario da rede. Uma consulta so' para o
    // quadro inteiro. Tabela ausente ou sem ninguem marcado: o catch engole e o
    // card fica como sempre foi.
    try {
      const idsRede = Array.from(new Set(
        (rows as any[]).map((r) => String(r.customerId || '')).filter(Boolean)
      ));
      if (idsRede.length) {
        const lista = idsRede.map((i) => `'${String(i).replace(/'/g, "''")}'`).join(',');
        const res: any = await db.execute(sql.raw(`
          SELECT m.customer_id AS entrega_id,
                 r.nome AS rede_nome,
                 COALESCE(NULLIF(d.company_name,''), d.name, d.fantasy_name) AS dest_nome,
                 NULLIF(regexp_replace(COALESCE(NULLIF(d.cnpj,''),NULLIF(d.cpf,''),''),'[^0-9]','','g'),'') AS dest_doc,
                 d.city AS dest_cidade, d.state AS dest_uf
          FROM cliente_rede_membros m
          JOIN cliente_rede_membros dm ON dm.rede_id = m.rede_id AND dm.papel = 'destinatario'
          JOIN cliente_redes r ON r.id = m.rede_id
          JOIN customers d ON d.id = dm.customer_id
          WHERE m.papel = 'entrega'
            AND dm.customer_id <> m.customer_id
            AND m.customer_id IN (${lista})`));
        const porCliente = new Map<string, any>();
        for (const x of ((res?.rows ?? res ?? []) as any[])) porCliente.set(String(x.entrega_id), x);
        for (const r of rows as any[]) {
          const d = porCliente.get(String(r.customerId || ''));
          if (!d) continue;
          (r as any).redeNome = d.rede_nome || null;
          (r as any).redeDestinatarioNome = d.dest_nome || null;
          (r as any).redeDestinatarioDoc = d.dest_doc || null;
          (r as any).redeDestinatarioCidade = d.dest_cidade || null;
          (r as any).redeDestinatarioUf = d.dest_uf || null;
        }
      }
    } catch {}

    // ── PONTO DE ENTREGA sem CNPJ escolhido no pedido ─────────────────────────
    // O card mostra onde a mercadoria desce. Uma consulta para o quadro inteiro.
    try {
      const idsPontos = Array.from(new Set(
        (rows as any[]).map((r) => String((r as any).deliveryPointId || '')).filter(Boolean)
      ));
      if (idsPontos.length) {
        const lista = idsPontos.map((i) => `'${String(i).replace(/'/g, "''")}'`).join(',');
        const res: any = await db.execute(sql.raw(`
          SELECT id, nome, endereco, numero, bairro, cidade, uf, latitude, longitude
          FROM cliente_rede_pontos WHERE id IN (${lista})`));
        const porPonto = new Map<string, any>();
        for (const x of ((res?.rows ?? res ?? []) as any[])) porPonto.set(String(x.id), x);
        for (const r of rows as any[]) {
          const p = porPonto.get(String((r as any).deliveryPointId || ''));
          if (!p) continue;
          (r as any).pontoEntregaNome = p.nome || null;
          (r as any).pontoEntregaEndereco = [p.endereco, p.numero].filter(Boolean).join(', ') || null;
          (r as any).pontoEntregaBairro = p.bairro || null;
          (r as any).pontoEntregaCidade = p.cidade || null;
          (r as any).pontoEntregaUf = p.uf || null;
          const la = p.latitude == null || p.latitude === '' ? null : Number(p.latitude);
          const lo = p.longitude == null || p.longitude === '' ? null : Number(p.longitude);
          (r as any).pontoEntregaLat = Number.isFinite(la as any) ? la : null;
          (r as any).pontoEntregaLng = Number.isFinite(lo as any) ? lo : null;
        }
      }
    } catch {}

    return rows as any;
  }

  async getBillingPipelineItem(id: string): Promise<BillingPipeline | undefined> {
    const [item] = await db.select().from(billingPipeline).where(eq(billingPipeline.id, id));
    return item;
  }

  async createBillingPipelineItem(data: InsertBillingPipeline): Promise<BillingPipeline> {
    // 🧹 Camada 1 (ver server/order-lines.ts): item sem quantidade nao entra no
    // pipeline. Sanear AQUI cobre todos os caminhos de uma vez (venda do app,
    // hotsite, reconciliacao, duplicacao, balcao) sem depender de cada rota lembrar.
    const _clean: any = { ...(data as any) };
    if (Array.isArray(_clean.products)) {
      _clean.products = sanitizeOrderLines(_clean.products, 'createBillingPipelineItem').lines;
    }
    // ⭐ PRIORIDADE AUTOMATICA: cliente Classe A+ ou B+ ja entra no pipeline com a
    // estrela de roteirizacao marcada. A classe vem do snapshot diario
    // (tabela customer_classe, ver runSnapshotClasses). So LIGA a estrela: se o
    // card ja veio priorizado, mantem; nunca rebaixa. Falha (ex.: tabela ainda
    // nao criada) nao bloqueia a criacao do pedido.
    if (_clean.isPriority !== true && _clean.customerId) {
      try {
        const r: any = await db.execute(sql`SELECT classe FROM customer_classe WHERE customer_id = ${_clean.customerId} LIMIT 1`);
        const classe = r?.rows?.[0]?.classe ? String(r.rows[0].classe) : '';
        if (classe === 'A+' || classe === 'B+') _clean.isPriority = true;
      } catch { /* customer_classe pode nao existir ainda; ignora */ }
    }
    const [item] = await db.insert(billingPipeline).values(_clean).returning();
    return item;
  }

  async updateBillingPipelineItem(id: string, data: Partial<InsertBillingPipeline>): Promise<BillingPipeline> {
    const _clean: any = { ...(data as any) };
    if (Array.isArray(_clean.products)) {
      _clean.products = sanitizeOrderLines(_clean.products, `updateBillingPipelineItem ${id}`).lines;
    }
    const [item] = await db.update(billingPipeline).set({ ..._clean, updatedAt: new Date() }).where(eq(billingPipeline.id, id)).returning();
    return item;
  }

  async deleteBillingPipelineItem(id: string): Promise<void> {
    // NUNCA remove a linha: um card nao pode desaparecer do pipeline. "Excluir" =
    // mover para a etapa 'lixeira' (etapa final), preservando o card e o historico.
    // Restauravel. Garante o valor 'lixeira' no enum antes de usar (idempotente).
    if (!__lixeiraEnumReady) {
      try { await db.execute(sql`ALTER TYPE billing_pipeline_stage ADD VALUE IF NOT EXISTS 'lixeira'`); } catch {}
      __lixeiraEnumReady = true;
    }
    await db.execute(sql`
      UPDATE billing_pipeline
      SET stage = 'lixeira', updated_at = now(),
          stage_history = COALESCE(stage_history, '[]'::jsonb) || jsonb_build_object(
            'stage', 'lixeira',
            'changedAt', to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD"T"HH24:MI:SS'),
            'changedBy', 'exclusao'
          )::jsonb
      WHERE id = ${id} AND stage <> 'lixeira'`);
  }

  // Remocao REAL da linha do pipeline. Uso restrito: mudanca de REPRESENTACAO em que
  // o pedido continua existindo em OUTRA tabela (ex.: bloqueio -> blocked_orders, que
  // aparece na coluna "Bloqueados" e volta ao pipeline na liberacao). NAO usar para
  // "excluir" do usuario (isso e o soft-delete acima, que vai para a Lixeira).
  async hardRemoveBillingPipelineItem(id: string): Promise<void> {
    await db.delete(billingPipeline).where(eq(billingPipeline.id, id));
  }

  // ============================================================================
  // Financial Module - Chart of Accounts
  // ============================================================================

  async getChartOfAccounts(instanceId?: string): Promise<ChartOfAccount[]> {
    if (instanceId) {
      return db.select().from(chartOfAccounts).where(
        or(eq(chartOfAccounts.omieInstanceId, instanceId), isNull(chartOfAccounts.omieInstanceId))
      ).orderBy(asc(chartOfAccounts.code));
    }
    return db.select().from(chartOfAccounts).orderBy(asc(chartOfAccounts.code));
  }

  async getChartOfAccount(id: string): Promise<ChartOfAccount | undefined> {
    const [item] = await db.select().from(chartOfAccounts).where(eq(chartOfAccounts.id, id));
    return item;
  }

  async createChartOfAccount(data: InsertChartOfAccount): Promise<ChartOfAccount> {
    const [item] = await db.insert(chartOfAccounts).values(data).returning();
    return item;
  }

  async updateChartOfAccount(id: string, data: Partial<InsertChartOfAccount>): Promise<ChartOfAccount> {
    const [item] = await db.update(chartOfAccounts).set(data).where(eq(chartOfAccounts.id, id)).returning();
    return item;
  }

  async deleteChartOfAccount(id: string): Promise<void> {
    await db.delete(chartOfAccounts).where(eq(chartOfAccounts.id, id));
  }

  // ============================================================================
  // Financial Module - Financial Accounts
  // ============================================================================

  async getFinancialAccounts(instanceId?: string): Promise<FinancialAccount[]> {
    if (instanceId) {
      return db.select().from(financialAccounts).where(eq(financialAccounts.omieInstanceId, instanceId)).orderBy(desc(financialAccounts.createdAt));
    }
    return db.select().from(financialAccounts).orderBy(desc(financialAccounts.createdAt));
  }

  async getFinancialAccount(id: string): Promise<FinancialAccount | undefined> {
    const [item] = await db.select().from(financialAccounts).where(eq(financialAccounts.id, id));
    return item;
  }

  async createFinancialAccount(data: InsertFinancialAccount): Promise<FinancialAccount> {
    const [item] = await db.insert(financialAccounts).values(data).returning();
    return item;
  }

  async updateFinancialAccount(id: string, data: Partial<InsertFinancialAccount>): Promise<FinancialAccount> {
    const [item] = await db.update(financialAccounts).set(data).where(eq(financialAccounts.id, id)).returning();
    return item;
  }

  async deleteFinancialAccount(id: string): Promise<void> {
    await db.delete(financialAccounts).where(eq(financialAccounts.id, id));
  }

  // ============================================================================
  // Financial Module - Account Movements (immutable)
  // ============================================================================

  async getAccountMovements(accountId: string, filters?: { startDate?: Date; endDate?: Date; limit?: number; offset?: number }): Promise<AccountMovement[]> {
    const conditions = [eq(accountMovements.financialAccountId, accountId)];
    if (filters?.startDate) conditions.push(gte(accountMovements.createdAt, filters.startDate));
    if (filters?.endDate) conditions.push(lte(accountMovements.createdAt, filters.endDate));
    
    let query = db.select().from(accountMovements).where(and(...conditions)).orderBy(desc(accountMovements.createdAt));
    if (filters?.limit) query = (query as any).limit(filters.limit);
    if (filters?.offset) query = (query as any).offset(filters.offset);
    return query;
  }

  async createAccountMovement(data: InsertAccountMovement): Promise<AccountMovement> {
    const [item] = await db.insert(accountMovements).values(data).returning();
    return item;
  }

  // ============================================================================
  // Financial Module - PIX Charges
  // ============================================================================

  async getPixCharges(filters?: { financialAccountId?: string; status?: string; instanceId?: string; receivableId?: string; startDate?: Date; endDate?: Date }): Promise<PixCharge[]> {
    const conditions = [];
    if (filters?.financialAccountId) conditions.push(eq(pixCharges.financialAccountId, filters.financialAccountId));
    if (filters?.status) conditions.push(eq(pixCharges.status, filters.status as any));
    if (filters?.instanceId) conditions.push(eq(pixCharges.omieInstanceId, filters.instanceId));
    if (filters?.receivableId) conditions.push(eq(pixCharges.receivableId, filters.receivableId));
    if (filters?.startDate) conditions.push(gte(pixCharges.createdAt, filters.startDate));
    if (filters?.endDate) conditions.push(lte(pixCharges.createdAt, filters.endDate));

    if (conditions.length > 0) {
      return db.select().from(pixCharges).where(and(...conditions)).orderBy(desc(pixCharges.createdAt));
    }
    return db.select().from(pixCharges).orderBy(desc(pixCharges.createdAt));
  }

  async getPixCharge(id: string): Promise<PixCharge | undefined> {
    const [item] = await db.select().from(pixCharges).where(eq(pixCharges.id, id));
    return item;
  }

  async getPixChargeByTxid(txid: string): Promise<PixCharge | undefined> {
    const [item] = await db.select().from(pixCharges).where(eq(pixCharges.txid, txid));
    return item;
  }

  async createPixCharge(data: InsertPixCharge): Promise<PixCharge> {
    const [item] = await db.insert(pixCharges).values(data).returning();
    // ENVIO AUTOMATICO (22/ago/2026): ponto central — todos os provedores (BB e Inter)
    // criam a cobranca PIX por aqui. Fire-and-forget.
    if (item?.id && (item as any).customerId) {
      void import('./doc-triggers')
        .then(m => m.dispararDocPix(String(item.id)))
        .catch((e: any) => console.error('[PIX] envio automatico (ignorado):', e?.message));
    }
    return item;
  }

  async updatePixCharge(id: string, data: Partial<InsertPixCharge>): Promise<PixCharge> {
    const [item] = await db.update(pixCharges).set({ ...data, updatedAt: new Date() }).where(eq(pixCharges.id, id)).returning();
    return item;
  }

  // ============================================================================
  // Financial Module - Receivables
  // ============================================================================

  async getReceivables(filters?: { excludePdd?: boolean; customerId?: string; status?: string; instanceId?: string; startDate?: Date; endDate?: Date; dueDateStart?: Date; dueDateEnd?: Date; paymentMethod?: string; chartAccountId?: string }): Promise<Receivable[]> {
    const conditions: any[] = [isNull(receivables.deletedAt)]; // FASE 1b: soft-delete fora das listas
    if (filters?.customerId) conditions.push(eq(receivables.customerId, filters.customerId));
    if (filters?.status === 'pdd') {
      // PDD = título EM ABERTO classificado pelo admin como Previsão de Devedor Duvidoso.
      conditions.push(and(inArray(receivables.status, ['a_vencer', 'vencida'] as any), sql`${receivables.pddAt} IS NOT NULL`)!);
    } else if (filters?.status === 'vencida') {
      // VENCIDA = título EM ABERTO (a_vencer/vencida) cujo vencimento JÁ PASSOU por
      // DIA-CALENDÁRIO (fuso Brasil). A régua é SEMPRE a data, NUNCA o flag gravado:
      // um título que já venceu e depois teve o vencimento REpostergado (renegociação /
      // boleto unificado) ou uma baixa desfeita fica 'vencida' no banco COM vencimento
      // hoje/futuro — e NÃO é mais vencido. Vence HOJE (qualquer hora) NÃO é vencida.
      conditions.push(and(inArray(receivables.status, ['a_vencer', 'vencida'] as any), sql`(${receivables.dueDate})::date < (now() AT TIME ZONE 'America/Sao_Paulo')::date`)!);
    } else if (filters?.status === 'a_vencer') {
      // A VENCER = título em aberto cujo vencimento é HOJE ou FUTURO (dia-calendário BRT),
      // mesmo que o status gravado seja 'vencida' (vencimento repostergado / baixa desfeita).
      conditions.push(and(inArray(receivables.status, ['a_vencer', 'vencida'] as any), sql`(${receivables.dueDate})::date >= (now() AT TIME ZONE 'America/Sao_Paulo')::date`)!);
    } else if (filters?.status) {
      conditions.push(eq(receivables.status, filters.status as any));
    }
    // Tela Contas a Receber: com filtro Vencida/A Vencer, títulos em PDD saem da lista
    // (têm o filtro próprio). Os demais chamadores (alertas, relatórios) não mudam.
    if (filters?.excludePdd && (filters?.status === 'vencida' || filters?.status === 'a_vencer')) {
      conditions.push(sql`${receivables.pddAt} IS NULL`);
    }
    if (filters?.instanceId) conditions.push(eq(receivables.omieInstanceId, filters.instanceId));
    if (filters?.startDate) conditions.push(gte(receivables.issueDate, filters.startDate));
    if (filters?.endDate) conditions.push(lte(receivables.issueDate, filters.endDate));
    if (filters?.dueDateStart) conditions.push(gte(receivables.dueDate, filters.dueDateStart));
    if (filters?.dueDateEnd) conditions.push(lte(receivables.dueDate, filters.dueDateEnd));
    if (filters?.paymentMethod) conditions.push(eq(receivables.paymentMethod, filters.paymentMethod as any));
    if (filters?.chartAccountId) conditions.push(eq(receivables.chartAccountId, filters.chartAccountId));

    const rows = conditions.length > 0
      ? await db.select().from(receivables).where(and(...conditions)).orderBy(desc(receivables.createdAt))
      : await db.select().from(receivables).orderBy(desc(receivables.createdAt));
    // Recomputa o status EXIBIDO de títulos EM ABERTO por DIA-CALENDÁRIO (fuso Brasil),
    // nas DUAS direções: a_vencer com vencimento ANTERIOR a hoje => vencida; e vencida
    // com vencimento HOJE ou FUTURO (vencimento repostergado por renegociação/boleto
    // unificado, ou baixa desfeita) => a_vencer. Assim o status exibido é SEMPRE função da
    // data, nunca de um flag defasado. Vence HOJE NÃO é vencida. (recebida/cancelada não muda.)
    // HOJE e um INSTANTE -> lido no fuso do Brasil.
    // VENCIMENTO e DATA DE CALENDARIO (meia-noite UTC) -> lido em 'UTC', SEM conversao.
    // Ler o vencimento em America/Sao_Paulo subtraia 3h de uma data que nao tem hora e
    // jogava 2026-08-11T00:00Z para 10/08: TODO titulo que vencia HOJE aparecia VENCIDO.
    // Ver shared/tempo.ts.
    const _hojeBR = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    for (const r of rows) {
      if (((r.status as any) === 'a_vencer' || (r.status as any) === 'vencida') && r.dueDate) {
        const _dueBR = new Date(r.dueDate).toLocaleDateString('en-CA', { timeZone: 'UTC' });
        (r as any).status = _dueBR < _hojeBR ? 'vencida' : 'a_vencer';
      }
    }
    try {
      const pipeIds = Array.from(new Set(rows.map((r) => r.billingPipelineId).filter(Boolean)));
      if (pipeIds.length > 0) {
        const pipes = await db.select({ id: billingPipeline.id, sellerName: billingPipeline.sellerName, invoiceNumber: billingPipeline.invoiceNumber }).from(billingPipeline).where(inArray(billingPipeline.id, pipeIds));
        const sm = new Map(pipes.map((p) => [p.id, p.sellerName]));
        const nfm = new Map(pipes.map((p) => [p.id, p.invoiceNumber]));
        for (const r of rows) {
          r.sellerName = sm.get(r.billingPipelineId) || null;
          // NUMERO DA NOTA: recebivel criado pelo pipeline ANTES da NF-e fica com "TIT-<pedido>".
          // Quando a NF-e sai, o item do pipeline ganha invoice_number "NF-xxxx", mas o titulo do
          // recebivel nao era atualizado (o reparo existente so cobre NF-e vinculada por
          // fiscal_invoice_id, aqui nulo). Exibe o numero real da NF quando o titulo ainda e "TIT-%".
          const _nf = nfm.get(r.billingPipelineId);
          if (_nf && /^NF-/.test(String(_nf)) && /^TIT-/.test(String((r as any).titleNumber || ''))) (r as any).titleNumber = String(_nf);
        }
      }
      // Fallback (paridade c/ 1.0): vendedor a partir do cadastro do cliente (por id OU por documento) p/ recebiveis sem pipeline
      const needSeller = rows.filter((r) => !r.sellerName);
      if (needSeller.length > 0) {
        const allUsers = await db.select({ id: users.id, firstName: users.firstName, lastName: users.lastName, email: users.email, omieVendorCode: users.omieVendorCode }).from(users);
        const nameOf = (u: any) => (`${u.firstName || ''} ${u.lastName || ''}`.trim()) || u.email || null;
        const byId = new Map<string, any>(); const byCode = new Map<string, any>();
        for (const u of allUsers) { byId.set(u.id, u); if (u.omieVendorCode) byCode.set(String(u.omieVendorCode), u); }
        const resolveSeller = (sid: any): string | null => {
          if (!sid) return null;
          const str = String(sid);
          const u = byId.get(str) || byCode.get(str) || byCode.get(str.replace('omie-vendor-', ''));
          return u ? nameOf(u) : null;
        };
        const digitsOnly = (x: any) => String(x || '').replace(/\D/g, '');
        const allCusts = await db.select({ id: customers.id, cnpj: customers.cnpj, cpf: customers.cpf, sellerId: customers.sellerId }).from(customers);
        const sellerById = new Map<string, any>(); const sellerByDoc = new Map<string, any>();
        for (const c of allCusts) {
          if (c.id) sellerById.set(c.id, c.sellerId);
          const d = digitsOnly(c.cnpj) || digitsOnly(c.cpf);
          if (d && d.length >= 11 && c.sellerId && !sellerByDoc.has(d)) sellerByDoc.set(d, c.sellerId);
        }
        for (const r of needSeller) {
          let sid: any = r.customerId ? sellerById.get(r.customerId) : null;
          if (!sid && (r as any).customerDocument) sid = sellerByDoc.get(digitsOnly((r as any).customerDocument));
          const nm = resolveSeller(sid);
          if (nm) r.sellerName = nm;
        }
      }
    } catch (e) { /* enrich sellerName: best-effort */ }
    return rows;
  }

  async getReceivable(id: string): Promise<Receivable | undefined> {
    const [item] = await db.select().from(receivables).where(and(eq(receivables.id, id), isNull(receivables.deletedAt)));
    return item;
  }

  // ==========================================================================
  // TRAVA DE CATEGORIA OBRIGATÓRIA (regra Honest, 23/set/2026)
  // --------------------------------------------------------------------------
  // Nenhuma conta a RECEBER ou a PAGAR é gravada sem chart_account_id (categoria
  // DRE). A trava fica AQUI, no núcleo, e não em cada endpoint — assim TODA
  // origem (formulário manual, pipeline de faturamento, conciliação bancária,
  // boleto BB, Cielo EDI, etc.) fica coberta por um ponto só.
  // Resolução, em ordem: (1) categoria explícita no payload; (2) por contexto
  // (recebível → conta-filha de receita_bruta = "Receita de Vendas de Produtos";
  // pagável → categoria PREDOMINANTE já usada por ESTE fornecedor); (3) categoria
  // -padrão configurável em system_settings; se nada resolver E o modo for
  // 'bloquear', lança erro. Modo padrão = 'padrao' (nunca quebra um fluxo).
  private async _settingValue(key: string): Promise<string | null> {
    try {
      const r: any = await db.execute(sql`SELECT value FROM system_settings WHERE key = ${key} LIMIT 1`);
      const v = (r?.rows ?? r ?? [])[0]?.value;
      return v ? String(v) : null;
    } catch { return null; }
  }
  private async _resolveReceivableCategory(data: any): Promise<string | null> {
    if (data?.chartAccountId) return data.chartAccountId;
    try {
      const r: any = await db.execute(sql`SELECT id FROM chart_of_accounts WHERE dre_group = 'receita_bruta' AND code LIKE '%.%' AND is_active = true ORDER BY code LIMIT 1`);
      const id = (r?.rows ?? r ?? [])[0]?.id;
      if (id) return String(id);
    } catch {}
    return await this._settingValue('dre_categoria_padrao_receber');
  }
  private async _resolvePayableCategory(data: any): Promise<string | null> {
    if (data?.chartAccountId) return data.chartAccountId;
    try {
      const doc = data?.supplierDocument ? String(data.supplierDocument).replace(/\D/g, '') : '';
      const nm = String(data?.supplierName || '').trim().toUpperCase();
      const r: any = await db.execute(sql`
        SELECT chart_account_id AS id, count(*) AS n FROM payables
        WHERE chart_account_id IS NOT NULL AND deleted_at IS NULL
          AND ( (${doc} <> '' AND regexp_replace(COALESCE(supplier_document, ''), '[^0-9]', '', 'g') = ${doc})
                OR (${doc} = '' AND upper(trim(supplier_name)) = ${nm}) )
        GROUP BY chart_account_id ORDER BY n DESC LIMIT 1`);
      const id = (r?.rows ?? r ?? [])[0]?.id;
      if (id) return String(id);
    } catch {}
    return await this._settingValue('dre_categoria_padrao_pagar');
  }
  private async _assertCategoria(kind: 'receivable' | 'payable', caid: string | null): Promise<void> {
    if (caid) return;
    const modo = (await this._settingValue('categoria_obrigatoria_modo')) || 'padrao';
    const setKey = kind === 'receivable' ? 'dre_categoria_padrao_receber' : 'dre_categoria_padrao_pagar';
    throw new Error(`CATEGORIA_OBRIGATORIA: conta a ${kind === 'receivable' ? 'receber' : 'pagar'} sem categoria DRE. `
      + `Selecione a categoria (plano de contas) ou configure a categoria-padrão em system_settings.${setKey}. (modo=${modo})`);
  }

  // ETAPA 3 — PREVISAO DE LIQUIDACAO. Quando o dinheiro deve cair, por forma de
  // pagamento: boleto = vencimento; PIX/dinheiro/transferencia = a vista (emissao);
  // cartao = D+30 (contrato Cielo: credito a vista D+30; debito D+1 nao e separavel
  // pela forma, entao usamos o teto D+30). Sem forma conhecida: cai no vencimento.
  private _expectedSettlement(method: any, issueDate: any, dueDate: any): Date | null {
    const d = (x: any) => { if (!x) return null; const v = x instanceof Date ? x : new Date(x); return isNaN(v.getTime()) ? null : v; };
    const issue = d(issueDate), due = d(dueDate);
    const m = String(method || '').toLowerCase();
    if (m.includes('boleto')) return due || issue;
    if (m.includes('pix') || m.includes('dinheiro') || m.includes('transfer') || m.includes('vista') || m.includes('especie')) return issue || due;
    if (m.includes('cart') || m.includes('card')) {
      const base = issue || due; if (!base) return null;
      const s = new Date(base.getTime()); s.setUTCDate(s.getUTCDate() + 30); return s;
    }
    return due || issue;
  }

  async createReceivable(data: InsertReceivable): Promise<Receivable> {
    const caid = await this._resolveReceivableCategory(data as any);
    await this._assertCategoria('receivable', caid);
    const [item] = await db.insert(receivables).values({ ...(data as any), chartAccountId: caid }).returning();
    // Carimba a previsao de liquidacao (coluna gerida por SQL cru; fora do schema
    // drizzle). So preenche se ainda nao veio no payload e se der para calcular.
    try {
      if (item && !(item as any).expectedSettlementDate && !(data as any).expectedSettlementDate) {
        const esd = this._expectedSettlement((data as any).paymentMethod ?? (item as any).paymentMethod, (item as any).issueDate, (item as any).dueDate);
        if (esd) await db.execute(sql`UPDATE receivables SET expected_settlement_date = ${esd.toISOString()} WHERE id = ${(item as any).id} AND expected_settlement_date IS NULL`);
      }
    } catch (e: any) { console.warn('[RECEIVABLE] expected_settlement_date falhou:', e?.message || e); }
    return item;
  }

  // ==========================================================================
  // TRAVA DE INTEGRIDADE DA BAIXA (regra Honest, 23/jul/2026)
  // --------------------------------------------------------------------------
  // Um título BAIXADO (status recebida/paga OU quitado 100%) que esteja
  // CONCILIADO (com vínculo bancário ATIVO em bank_statement_item_matches) NÃO
  // pode ter a baixa revertida — nem rebaixar o status, nem reduzir o
  // amount_paid — por NENHUM caminho: automação, sync, cron ou edição direta.
  // A ÚNICA forma de reverter é DESFAZER antes a conciliação bancária, que é
  // a única rotina autorizada a passar __allowUnsettle=true.
  // Consequência: conciliação continua dando baixa automática (settle sobe o
  // status, nunca é bloqueado); e a baixa fica presa à conciliação.
  // ==========================================================================
  private async assertBaixaLock(kind: 'receivable' | 'payable', id: string, data: any): Promise<void> {
    if (!data || data.__allowUnsettle === true) return;
    const settled = kind === 'receivable' ? 'recebida' : 'paga';
    // Só checa quando o update TENTA rebaixar: mudar status p/ != baixado, ou tocar no amount_paid.
    const touchesStatusDown = data.status !== undefined && String(data.status) !== settled;
    const touchesPaid = data.amountPaid !== undefined;
    if (!touchesStatusDown && !touchesPaid) return;
    const q = kind === 'receivable'
      ? await db.execute(sql`
          SELECT t.status::text AS status, t.amount::numeric AS amount, COALESCE(t.amount_paid,0)::numeric AS paid,
                 EXISTS(SELECT 1 FROM bank_statement_item_matches m WHERE m.receivable_id = t.id) AS conciliado
          FROM receivables t WHERE t.id = ${id}`)
      : await db.execute(sql`
          SELECT t.status::text AS status, t.amount::numeric AS amount, COALESCE(t.amount_paid,0)::numeric AS paid,
                 EXISTS(SELECT 1 FROM bank_statement_item_matches m WHERE m.payable_id = t.id) AS conciliado
          FROM payables t WHERE t.id = ${id}`);
    const cur: any = (q as any).rows?.[0];
    if (!cur || cur.conciliado !== true) return; // sem conciliação ativa a regra de acoplamento não trava
    const amount = Number(cur.amount || 0);
    const paid = Number(cur.paid || 0);
    const isSettled = String(cur.status) === settled || (amount > 0 && paid >= amount - 0.005);
    if (!isSettled) return;
    const newPaidDown = data.amountPaid !== undefined && Number(data.amountPaid) < amount - 0.005;
    if (touchesStatusDown || newPaidDown) {
      throw new Error('BAIXA_TRAVADA: título baixado e conciliado — desfaça a conciliação bancária (Conciliação → Desfazer) antes de estornar a baixa ou alterar o status.');
    }
  }

  private async assertNaoConciliado(kind: 'receivable' | 'payable', id: string): Promise<void> {
    const q = kind === 'receivable'
      ? await db.execute(sql`SELECT EXISTS(SELECT 1 FROM bank_statement_item_matches m WHERE m.receivable_id = ${id}) AS conciliado`)
      : await db.execute(sql`SELECT EXISTS(SELECT 1 FROM bank_statement_item_matches m WHERE m.payable_id = ${id}) AS conciliado`);
    if (((q as any).rows?.[0] as any)?.conciliado === true) {
      throw new Error('BAIXA_TRAVADA: título conciliado — desfaça a conciliação bancária antes de excluir.');
    }
  }

  async updateReceivable(id: string, data: Partial<InsertReceivable>): Promise<Receivable> {
    await this.assertBaixaLock('receivable', id, data);
    const { __allowUnsettle, ...clean } = data as any;
    const [item] = await db.update(receivables).set({ ...clean, updatedAt: new Date() }).where(eq(receivables.id, id)).returning();
    // Titulo FECHADO no Integra = cobranca extinta no banco (boleto baixado no BB,
    // PIX removido) — fato unico, some do DDA do cliente. Ver server/cobranca-extincao.ts.
    const stNovo = String((clean as any).status || '');
    if (stNovo === 'recebida' || stNovo === 'cancelada') {
      import('./cobranca-extincao').then((m) => m.dispararExtincao(id, 'status:' + stNovo)).catch(() => {});
    }
    return item;
  }

  async deleteReceivable(id: string, deletedBy?: string | null): Promise<void> {
    await this.assertNaoConciliado('receivable', id);
    // FASE 1b: soft-delete - nada e apagado fisicamente; marca deleted_at/deleted_by.
    await db.update(receivables).set({ deletedAt: new Date(), deletedBy: deletedBy ?? null } as any).where(eq(receivables.id, id));
    import('./cobranca-extincao').then((m) => m.dispararExtincao(id, 'exclusao')).catch(() => {});
  }

  async restoreReceivable(id: string): Promise<Receivable | undefined> {
    const [item] = await db.update(receivables).set({ deletedAt: null, deletedBy: null } as any).where(eq(receivables.id, id)).returning();
    return item;
  }

  async getDeletedReceivables(): Promise<Receivable[]> {
    return db.select().from(receivables).where(isNotNull(receivables.deletedAt)).orderBy(desc(receivables.deletedAt)).limit(300);
  }

  // ============================================================================
  // Financial Module - Receivable Payments
  // ============================================================================

  async getReceivablePayments(receivableId: string): Promise<ReceivablePayment[]> {
    return db.select().from(receivablePayments).where(eq(receivablePayments.receivableId, receivableId)).orderBy(desc(receivablePayments.createdAt));
  }

  async createReceivablePayment(data: InsertReceivablePayment): Promise<ReceivablePayment> {
    const [item] = await db.insert(receivablePayments).values(data).returning();
    return item;
  }

  // ============================================================================
  // Financial Module - Payables
  // ============================================================================

  async getPayables(filters?: { supplierDocument?: string; status?: string; instanceId?: string; startDate?: Date; endDate?: Date; dueDateStart?: Date; dueDateEnd?: Date; source?: string; chartAccountId?: string }): Promise<Payable[]> {
    const conditions: any[] = [isNull(payables.deletedAt)]; // FASE 1b: soft-delete fora das listas
    if (filters?.supplierDocument) conditions.push(eq(payables.supplierDocument, filters.supplierDocument));
    if (filters?.status) conditions.push(eq(payables.status, filters.status as any));
    if (filters?.instanceId) conditions.push(eq(payables.omieInstanceId, filters.instanceId));
    if (filters?.startDate) conditions.push(gte(payables.issueDate, filters.startDate));
    if (filters?.endDate) conditions.push(lte(payables.issueDate, filters.endDate));
    if (filters?.dueDateStart) conditions.push(gte(payables.dueDate, filters.dueDateStart));
    if (filters?.dueDateEnd) conditions.push(lte(payables.dueDate, filters.dueDateEnd));
    if (filters?.source) conditions.push(eq(payables.source, filters.source as any));
    if (filters?.chartAccountId) conditions.push(eq(payables.chartAccountId, filters.chartAccountId));

    if (conditions.length > 0) {
      return db.select().from(payables).where(and(...conditions)).orderBy(desc(payables.createdAt));
    }
    return db.select().from(payables).orderBy(desc(payables.createdAt));
  }

  async getPayable(id: string): Promise<Payable | undefined> {
    const [item] = await db.select().from(payables).where(and(eq(payables.id, id), isNull(payables.deletedAt)));
    return item;
  }

  async createPayable(data: InsertPayable): Promise<Payable> {
    const caid = await this._resolvePayableCategory(data as any);
    await this._assertCategoria('payable', caid);
    const [item] = await db.insert(payables).values({ ...(data as any), chartAccountId: caid }).returning();
    return item;
  }

  async updatePayable(id: string, data: Partial<InsertPayable>): Promise<Payable> {
    await this.assertBaixaLock('payable', id, data);
    const { __allowUnsettle, ...clean } = data as any;
    const [item] = await db.update(payables).set({ ...clean, updatedAt: new Date() }).where(eq(payables.id, id)).returning();
    return item;
  }

  async deletePayable(id: string, deletedBy?: string | null): Promise<void> {
    await this.assertNaoConciliado('payable', id);
    // FASE 1b: soft-delete - nada e apagado fisicamente; marca deleted_at/deleted_by.
    await db.update(payables).set({ deletedAt: new Date(), deletedBy: deletedBy ?? null } as any).where(eq(payables.id, id));
  }

  async restorePayable(id: string): Promise<Payable | undefined> {
    const [item] = await db.update(payables).set({ deletedAt: null, deletedBy: null } as any).where(eq(payables.id, id)).returning();
    return item;
  }

  async getDeletedPayables(): Promise<Payable[]> {
    return db.select().from(payables).where(isNotNull(payables.deletedAt)).orderBy(desc(payables.deletedAt)).limit(300);
  }

  // ============================================================================
  // Financial Module - Payable Payments
  // ============================================================================

  async getPayablePayments(payableId: string): Promise<PayablePayment[]> {
    return db.select().from(payablePayments).where(eq(payablePayments.payableId, payableId)).orderBy(desc(payablePayments.createdAt));
  }

  async createPayablePayment(data: InsertPayablePayment): Promise<PayablePayment> {
    const [item] = await db.insert(payablePayments).values(data).returning();
    return item;
  }

  // ============================================================================
  // Financial Module - SPED Exports
  // ============================================================================

  async getSpedExports(instanceId?: string): Promise<SpedExport[]> {
    if (instanceId) {
      return db.select().from(spedExports).where(eq(spedExports.omieInstanceId, instanceId)).orderBy(desc(spedExports.createdAt));
    }
    return db.select().from(spedExports).orderBy(desc(spedExports.createdAt));
  }

  async createSpedExport(data: InsertSpedExport): Promise<SpedExport> {
    const [item] = await db.insert(spedExports).values(data).returning();
    return item;
  }
}

export const storage = new DatabaseStorage();
