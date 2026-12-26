import { Module } from '@nestjs/common';
import { ProcurementController } from './procurement.controller.js';
import { OrdersService } from './orders.service.js';
import { InventoriesService } from './inventories.service.js';
import { SuppliersService } from './suppliers.service.js';

@Module({ controllers: [ProcurementController], providers: [OrdersService, InventoriesService, SuppliersService] })
export class ProcurementModule {}
